import type { WorkflowGraphInput, WorkflowTriggerDef } from "@flowcraft/shared";

export const ORDER_FULFILMENT_NAME = "Order Fulfilment";

export const ORDER_FULFILMENT_TRIGGERS: WorkflowTriggerDef[] = [
  {
    id: "trg_order_placed",
    eventType: "order.placed",
    filterExpression: "payload.amount > 0",
    enabled: true,
  },
];

export function buildOrderFulfilmentGraph(mockPartnersUrl: string): WorkflowGraphInput {
  const base = mockPartnersUrl.replace(/\/$/, "");
  return {
    nodes: [
      {
        id: "start_order",
        type: "start",
        position: { x: 60, y: 180 },
        data: {
          label: "Order Placed",
          triggerType: "webhook",
          webhookPath: "/hooks/orders",
          triggers: ORDER_FULFILMENT_TRIGGERS,
        },
      },
      {
        id: "reserve_inventory",
        type: "task",
        position: { x: 300, y: 180 },
        data: {
          label: "Reserve Inventory",
          taskKind: "http",
          timeoutMs: 4000,
          retries: 1,
          retryBackoffMs: 100,
          sideEffect: true,
          retryPolicy: {
            maxAttempts: 2,
            baseDelayMs: 80,
            factor: 2,
            maxDelayMs: 1000,
            jitter: true,
          },
          compensateAction: "releaseInventory",
          compensation: {
            method: "POST",
            url: `${base}/inventory/release`,
            bodyTemplate: '{"reservationId":"{{steps.reserve_inventory.output.reservationId}}"}',
            timeoutMs: 4000,
            retryPolicy: { maxAttempts: 2, baseDelayMs: 80, factor: 2, maxDelayMs: 500, jitter: true },
          },
          config: {
            method: "POST",
            url: `${base}/inventory/reserve`,
            headers: { "Content-Type": "application/json" },
            bodyTemplate: '{"orderId":"{{input.orderId}}","sku":"{{input.sku}}"}',
          },
        },
      },
      {
        id: "charge_payment",
        type: "task",
        position: { x: 560, y: 180 },
        data: {
          label: "Charge Payment",
          taskKind: "http",
          timeoutMs: 4000,
          retries: 1,
          retryBackoffMs: 100,
          sideEffect: true,
          retryPolicy: {
            maxAttempts: 2,
            baseDelayMs: 80,
            factor: 2,
            maxDelayMs: 1000,
            jitter: true,
          },
          compensateAction: "refundPayment",
          compensation: {
            method: "POST",
            url: `${base}/payments/refund`,
            bodyTemplate: '{"paymentId":"{{steps.charge_payment.output.paymentId}}"}',
            timeoutMs: 4000,
            retryPolicy: { maxAttempts: 2, baseDelayMs: 80, factor: 2, maxDelayMs: 500, jitter: true },
          },
          config: {
            method: "POST",
            url: `${base}/payments/charge`,
            headers: { "Content-Type": "application/json" },
            bodyTemplate: '{"orderId":"{{input.orderId}}","amount":{{input.amount}}}',
          },
        },
      },
      {
        id: "create_shipment",
        type: "task",
        position: { x: 820, y: 180 },
        data: {
          label: "Create Shipment",
          taskKind: "http",
          timeoutMs: 2500,
          retries: 1,
          retryBackoffMs: 100,
          sideEffect: true,
          retryPolicy: {
            maxAttempts: 2,
            baseDelayMs: 80,
            factor: 2,
            maxDelayMs: 1000,
            jitter: true,
          },
          compensateAction: "cancelShipment",
          compensation: {
            method: "POST",
            url: `${base}/shipping/cancel`,
            bodyTemplate: '{"shipmentId":"{{steps.create_shipment.output.shipmentId}}"}',
            timeoutMs: 4000,
            retryPolicy: { maxAttempts: 2, baseDelayMs: 80, factor: 2, maxDelayMs: 500, jitter: true },
          },
          config: {
            method: "POST",
            url: `${base}/shipping/create`,
            headers: { "Content-Type": "application/json" },
            bodyTemplate: '{"orderId":"{{input.orderId}}","paymentId":"{{steps.charge_payment.output.paymentId}}"}',
          },
        },
      },
      {
        id: "notify_customer",
        type: "task",
        position: { x: 1080, y: 180 },
        data: {
          label: "Notify Customer",
          taskKind: "notify",
          timeoutMs: 3000,
          retries: 0,
          retryBackoffMs: 0,
          config: {
            channel: "email",
            recipient: "{{input.customerEmail}}",
            template: "Order {{input.orderId}} shipped ({{steps.create_shipment.output.trackingNumber}})",
          },
        },
      },
      {
        id: "end_fulfilled",
        type: "end",
        position: { x: 1320, y: 180 },
        data: {
          label: "Fulfilled",
          outcome: "success",
        },
      },
    ],
    edges: [
      { id: "of_e1", source: "start_order", target: "reserve_inventory" },
      { id: "of_e2", source: "reserve_inventory", target: "charge_payment" },
      { id: "of_e3", source: "charge_payment", target: "create_shipment" },
      { id: "of_e4", source: "create_shipment", target: "notify_customer" },
      { id: "of_e5", source: "notify_customer", target: "end_fulfilled" },
    ],
  };
}
