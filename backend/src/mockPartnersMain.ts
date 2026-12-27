import "dotenv/config";
import { createMockPartnersApp } from "./services/mockPartners.js";

const port = Number(process.env.MOCK_PARTNERS_PORT ?? 4100);
const host = process.env.MOCK_PARTNERS_HOST ?? "0.0.0.0";
const { app } = createMockPartnersApp();

const server = app.listen(port, host, () => {
  console.log(`Flowcraft mock-partners service listening on http://${host}:${port}`);
});

const shutdown = () => {
  server.close(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
