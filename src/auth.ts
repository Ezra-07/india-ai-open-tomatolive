import "dotenv/config";
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
  ArgumentsHost,
  Catch,
  HttpException,
  createParamDecorator,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Response, Request } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { randomBytes } from "node:crypto";
export type Role = "customer" | "restaurant" | "rider" | "admin";
export type User = { id: string; role: Role; space: string; demo: boolean };
export const who = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().user,
);
export const roles = (...allow: Role[]) => SetMetadata("roles", allow);
export const open = () => SetMetadata("open", true);
export function fail(status: number, code: string, message: string): never {
  throw new HttpException({ code, message }, status);
}
export const uuid = (x: string) => z.uuid().parse(x);
export const point = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
const key = process.env.JWT_SECRET || randomBytes(48).toString("hex");
if (
  process.env.NODE_ENV === "production" &&
  (!process.env.JWT_SECRET || key.length < 32 || key.startsWith("replace-"))
)
  throw Error("Set a private JWT_SECRET of at least 32 characters");
export function token({ id, space, role, demo }: User) {
  return jwt.sign({ id, space, role, demo }, key, {
    expiresIn: "24h",
    issuer: "tomato",
    algorithm: "HS256",
  });
}
const buckets = new Map<string, { end: number; hits: number }>();
setInterval(() => {
  for (const [k, v] of buckets) if (v.end < Date.now()) buckets.delete(k);
}, 60000).unref();
function limit(k: string, n: number) {
  const t = Date.now();
  let b = buckets.get(k);
  if (!b || b.end < t) {
    b = { end: t + 60000, hits: 0 };
    buckets.set(k, b);
  }
  if (++b.hits > n)
    fail(429, "RATE_LIMIT", "Too many requests. Try again in a minute.");
}
@Injectable()
export class Guard implements CanActivate {
  constructor(private reflector: Reflector) {}
  canActivate(ctx: ExecutionContext) {
    const handler = ctx.getHandler(),
      req = ctx.switchToHttp().getRequest<Request & { user: User }>();
    if (this.reflector.get<boolean>("open", handler)) {
      limit(
        req.ip + handler.name,
        handler.name === "webhook"
          ? 4000
          : handler.name === "health"
            ? 1200
            : 60,
      );
      return true;
    }
    try {
      const raw = req.headers.authorization || "";
      if (!/^Bearer /i.test(raw)) throw Error();
      req.user = jwt.verify(raw.slice(7), key, {
        algorithms: ["HS256"],
        issuer: "tomato",
      }) as User;
    } catch {
      fail(401, "UNAUTHORIZED", "A valid bearer token is required.");
    }
    const allowed = this.reflector.get<Role[]>("roles", handler);
    if (allowed && !allowed.includes(req.user.role))
      fail(403, "FORBIDDEN", "This action is unavailable to your role.");
    limit(
      req.user.id + handler.name,
      handler.name === "ask" ? 30 : handler.name === "location" ? 100 : 3000,
    );
    return true;
  }
}
@Catch()
export class Errors {
  catch(e: any, ctx: ArgumentsHost) {
    const res = ctx.switchToHttp().getResponse<Response>();
    if (res.headersSent) {
      res.end();
      return;
    }
    const validation = e instanceof z.ZodError;
    const status = validation
      ? 400
      : e instanceof HttpException
        ? e.getStatus()
        : 500;
    const data = e instanceof HttpException ? (e.getResponse() as any) : null;
    if (status === 500) console.error("Request failed", e.code, e.message);
    res.status(status).json({
      error: {
        code: validation
          ? "INVALID_INPUT"
          : data?.code ||
            (
              {
                400: "BAD_REQUEST",
                404: "NOT_FOUND",
                413: "TOO_LARGE",
              } as any
            )[status] ||
            "SERVER_ERROR",
        message: validation
          ? "Please check the request fields."
          : data?.message || "The request could not be completed.",
        ...(validation
          ? {
              fields: e.issues.map((i) => ({
                path: i.path.join("."),
                message: i.message,
              })),
            }
          : {}),
      },
    });
  }
}
