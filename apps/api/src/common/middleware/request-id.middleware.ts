import { Injectable, NestMiddleware } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import { nanoid } from "nanoid";
import { runWithRequestContext } from "../audit/request-context";

export interface RequestWithId extends Request {
  requestId: string;
}

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: RequestWithId, res: Response, next: NextFunction) {
    const incoming = req.headers["x-request-id"];
    req.requestId = typeof incoming === "string" && incoming.length > 0 ? incoming : `req_${nanoid(16)}`;
    res.setHeader("x-request-id", req.requestId);
    const userAgent = req.headers["user-agent"];
    // Everything downstream of this request (controllers, services, AuditLogService) can read the
    // caller's ip / user agent / request id via getRequestContext().
    runWithRequestContext({ ipAddress: req.ip ?? null, userAgent: typeof userAgent === "string" ? userAgent : null, requestId: req.requestId }, () => next());
  }
}
