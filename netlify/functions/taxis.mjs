import { createApi, readRegistry } from "../../src/taxis.js";

const api = readRegistry().then(createApi);
export default async request => (await api)(request);
export const config = { path: "/v1/taxis" };
