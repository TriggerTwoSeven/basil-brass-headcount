import { ServiceError } from "./service";

/** Settings and OAuth endpoints are for the person running the app on their own computer. */
export function guardLocal(req: Request) {
  const host = (req.headers.get("host") ?? "").split(":")[0];
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "[::1]"].includes(host))
    throw new ServiceError(403, "This is only available when the app runs on your own computer.");
}
