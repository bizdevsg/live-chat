import { Controller, Get, Headers, Inject, Req, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { HealthCheck, HealthCheckService, PrismaHealthIndicator, type HealthCheckResult } from "@nestjs/terminus";
import type { Request } from "express";
import type Redis from "ioredis";
import { Public } from "../common/decorators/public.decorator";
import { PrismaService } from "../prisma/prisma.service";
import { REDIS_CLIENT } from "../redis/redis.module";
import { canSeeHealthDetails } from "./health-access";

/** What an anonymous caller gets: whether the service is up, never which component is behind it. */
type PublicHealth = Pick<HealthCheckResult, "status">;

@Public()
@Controller("health")
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly prismaHealth: PrismaHealthIndicator,
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly config: ConfigService,
  ) {}

  /**
   * Runs the checks and shapes the response: full component detail for internal callers (private
   * network or the HEALTH_INTERNAL_TOKEN header), a bare `{ status }` for everyone else. A failing
   * check is still HTTP 503 for both, so load balancers and uptime monitors keep working.
   */
  private async run(
    checks: Array<() => Promise<Record<string, { status: string }>>>,
    req: Request,
    token: string | string[] | undefined,
  ): Promise<HealthCheckResult | PublicHealth> {
    const detailed = canSeeHealthDetails({ ip: req.ip, token, expectedToken: this.config.get<string>("HEALTH_INTERNAL_TOKEN") });
    try {
      const result = await this.health.check(checks as never);
      return detailed ? result : { status: result.status };
    } catch (error) {
      if (!detailed && error instanceof ServiceUnavailableException) {
        throw new ServiceUnavailableException({ status: "error" });
      }
      throw error;
    }
  }

  private mysqlCheck() {
    return () => this.prismaHealth.pingCheck("mysql", this.prisma) as Promise<Record<string, { status: string }>>;
  }

  @Get()
  @HealthCheck()
  check(@Req() req: Request, @Headers("x-health-token") token?: string) {
    return this.run([this.mysqlCheck()], req, token);
  }

  @Get("live")
  live() {
    return { status: "ok" };
  }

  @Get("ready")
  @HealthCheck()
  ready(@Req() req: Request, @Headers("x-health-token") token?: string) {
    return this.run(
      [
        this.mysqlCheck(),
        async () => {
          const pong = await this.redis.ping();
          return { redis: { status: pong === "PONG" ? "up" : "down" } };
        },
      ],
      req,
      token,
    );
  }
}
