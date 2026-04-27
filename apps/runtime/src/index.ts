import { createRuntimeServer } from "./server";

const port = Number(process.env.AI_TEAM_RUNTIME_PORT ?? 41417);
const host = process.env.AI_TEAM_RUNTIME_HOST ?? "127.0.0.1";
const databasePath = process.env.AI_TEAM_DATABASE_PATH;

const server = await createRuntimeServer({ host, port, ...(databasePath ? { databasePath } : {}) });
await server.listen();
