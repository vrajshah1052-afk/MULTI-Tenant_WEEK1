import crypto from "node:crypto";
import express from "express";
import type { ChaosPreset, PartnerChaosConfig } from "@flowcraft/shared";

const DEFAULT_CHAOS = (tenantId: string): PartnerChaosConfig => ({
  tenantId,
  failRate: 0,
  latencyMs: 20,
  timeoutMs: 0,
  failNextN: {},
  failEndpoints: {},
  failCompensation: false,
  updatedAt: new Date().toISOString(),
});

export function presetToChaos(
  tenantId: string,
  preset: ChaosPreset
): PartnerChaosConfig {
  const base = DEFAULT_CHAOS(tenantId);
  switch (preset) {
    case "payment_fails":
      return {
        ...base,
        failEndpoints: { "/payments/charge": true },
      };
    case "shipment_timeout":
      return {
        ...base,
        failEndpoints: { "/shipping/create": true },
        timeoutMs: 9000,
      };
    case "refund_fails":
      return {
        ...base,
        failEndpoints: { "/shipping/create": true },
        failCompensation: true,
      };
    case "happy_path":
    default:
      return base;
  }
}

export class MockPartnersState {
  private readonly chaosByTenant = new Map<string, PartnerChaosConfig>();
  private readonly idempotencyCache = new Map<string, Record<string, unknown>>();
  public readonly requestLog: Array<{
    tenantId: string;
    endpoint: string;
    idempotencyKey: string | null;
    status: number;
    timestamp: string;
  }> = [];

  getChaos(tenantId: string): PartnerChaosConfig {
    return this.chaosByTenant.get(tenantId) ?? DEFAULT_CHAOS(tenantId);
  }

  setChaos(
    tenantId: string,
    patch: Partial<PartnerChaosConfig> & { preset?: ChaosPreset }
  ): PartnerChaosConfig {
    const base = patch.preset
      ? presetToChaos(tenantId, patch.preset)
      : this.getChaos(tenantId);
    const next: PartnerChaosConfig = {
      ...base,
      ...(patch.failRate !== undefined ? { failRate: patch.failRate } : {}),
      ...(patch.latencyMs !== undefined ? { latencyMs: patch.latencyMs } : {}),
      ...(patch.timeoutMs !== undefined ? { timeoutMs: patch.timeoutMs } : {}),
      ...(patch.failNextN !== undefined ? { failNextN: patch.failNextN } : {}),
      ...(patch.failEndpoints !== undefined
        ? { failEndpoints: patch.failEndpoints }
        : {}),
      ...(patch.failCompensation !== undefined
        ? { failCompensation: patch.failCompensation }
        : {}),
      tenantId,
      updatedAt: new Date().toISOString(),
    };
    this.chaosByTenant.set(tenantId, next);
    return next;
  }

  resetChaos(tenantId: string): PartnerChaosConfig {
    const clean = DEFAULT_CHAOS(tenantId);
    this.chaosByTenant.set(tenantId, clean);
    return clean;
  }

  consumeFailNextN(tenantId: string, endpoint: string): boolean {
    const cfg = this.getChaos(tenantId);
    const rem = cfg.failNextN[endpoint] ?? 0;
    if (rem > 0) {
      cfg.failNextN[endpoint] = rem - 1;
      this.chaosByTenant.set(tenantId, cfg);
      return true;
    }
    return false;
  }

  getCached(idemKey: string | null): Record<string, unknown> | undefined {
    return idemKey ? this.idempotencyCache.get(idemKey) : undefined;
  }

  setCached(idemKey: string | null, data: Record<string, unknown>): void {
    if (idemKey) this.idempotencyCache.set(idemKey, data);
  }
}

export function createMockPartnersApp(state = new MockPartnersState()) {
  const app = express();
  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "mock-partners" });
  });

  app.get("/chaos/:tenantId", (req, res) => {
    res.json({ chaos: state.getChaos(req.params.tenantId) });
  });

  app.post("/chaos/:tenantId", (req, res) => {
    const chaos = state.setChaos(req.params.tenantId, req.body ?? {});
    res.json({ chaos });
  });

  app.post("/chaos/:tenantId/reset", (req, res) => {
    const chaos = state.resetChaos(req.params.tenantId);
    res.json({ chaos });
  });

  app.get("/log", (_req, res) => {
    res.json({ log: state.requestLog.slice(-100) });
  });

  async function handlePartnerEndpoint(
    endpoint: string,
    isCompensation: boolean,
    req: express.Request,
    res: express.Response,
    buildPayload: () => Record<string, unknown>
  ) {
    const tenantId =
      req.header("x-tenant-id") ||
      String((req.body as { tenantId?: string })?.tenantId ?? "default");
    const idemKey = req.header("idempotency-key") ?? null;
    const chaos = state.getChaos(tenantId);

    // Apply artificial latency
    if (chaos.latencyMs > 0) {
      await new Promise((r) => setTimeout(r, Math.min(chaos.latencyMs, 2000)));
    }

    // Timeout simulation on failing endpoint
    if (!isCompensation && chaos.failEndpoints[endpoint] && chaos.timeoutMs > 0) {
      await new Promise((r) => setTimeout(r, chaos.timeoutMs));
    }

    const shouldFail =
      (isCompensation && chaos.failCompensation && endpoint === "/payments/refund") ||
      (!isCompensation && Boolean(chaos.failEndpoints[endpoint])) ||
      state.consumeFailNextN(tenantId, endpoint) ||
      (!isCompensation && chaos.failRate > 0 && Math.random() < chaos.failRate);

    if (shouldFail) {
      state.requestLog.push({
        tenantId,
        endpoint,
        idempotencyKey: idemKey,
        status: 503,
        timestamp: new Date().toISOString(),
      });
      res.status(503).json({
        error: `Chaos injected failure at ${endpoint}`,
        endpoint,
        tenantId,
        compensation: isCompensation,
      });
      return;
    }

    // Idempotency cache ensures effectively-once partner side effects
    const cached = state.getCached(idemKey);
    if (cached) {
      res.json({ ...cached, idempotentReplay: true });
      return;
    }

    const payload = buildPayload();
    state.setCached(idemKey, payload);
    state.requestLog.push({
      tenantId,
      endpoint,
      idempotencyKey: idemKey,
      status: 200,
      timestamp: new Date().toISOString(),
    });
    res.json(payload);
  }

  app.post("/inventory/reserve", (req, res) =>
    void handlePartnerEndpoint("/inventory/reserve", false, req, res, () => ({
      reservationId: `rsv_${crypto.randomBytes(4).toString("hex")}`,
      orderId: req.body?.orderId ?? "unknown",
      status: "reserved",
    }))
  );

  app.post("/inventory/release", (req, res) =>
    void handlePartnerEndpoint("/inventory/release", true, req, res, () => ({
      released: true,
      reservationId: req.body?.reservationId ?? "unknown",
    }))
  );

  app.post("/payments/charge", (req, res) =>
    void handlePartnerEndpoint("/payments/charge", false, req, res, () => ({
      paymentId: `pay_${crypto.randomBytes(4).toString("hex")}`,
      amount: req.body?.amount ?? 0,
      status: "charged",
    }))
  );

  app.post("/payments/refund", (req, res) =>
    void handlePartnerEndpoint("/payments/refund", true, req, res, () => ({
      refunded: true,
      paymentId: req.body?.paymentId ?? "unknown",
    }))
  );

  app.post("/shipping/create", (req, res) =>
    void handlePartnerEndpoint("/shipping/create", false, req, res, () => ({
      shipmentId: `shp_${crypto.randomBytes(4).toString("hex")}`,
      trackingNumber: `FC-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
      status: "scheduled",
    }))
  );

  app.post("/shipping/cancel", (req, res) =>
    void handlePartnerEndpoint("/shipping/cancel", true, req, res, () => ({
      cancelled: true,
      shipmentId: req.body?.shipmentId ?? "unknown",
    }))
  );

  app.post("/notify", (req, res) =>
    void handlePartnerEndpoint("/notify", false, req, res, () => ({
      sent: true,
      messageId: `msg_${crypto.randomBytes(4).toString("hex")}`,
    }))
  );

  return { app, state };
}
