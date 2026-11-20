import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { ValidationPipe } from "@nestjs/common";
import { NestExpressApplication } from "@nestjs/platform-express";
import { ConfigService } from "@nestjs/config";
import { SwaggerModule, DocumentBuilder } from "@nestjs/swagger";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { AppModule } from "./app.module";
import { PrismaService } from "./prisma/prisma.service";
import { createSwaggerBasicAuth, isSwaggerEnabled } from "./common/security/swagger";

function parseOrigin(value: string): { origin: string; host: string; hostname: string } | null {
  try {
    const parsed = new URL(value);
    return {
      origin: parsed.origin,
      host: parsed.host.toLowerCase(),
      hostname: parsed.hostname.toLowerCase(),
    };
  } catch {
    return null;
  }
}

function wildcardMatches(hostname: string, pattern: string) {
  if (!pattern.startsWith("*.")) return false;
  const suffix = pattern.slice(2);
  return hostname === suffix || hostname.endsWith(`.${suffix}`);
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true, bodyParser: false });
  const config = app.get(ConfigService);
  const prisma = app.get(PrismaService);
  const isProduction = config.get<string>("NODE_ENV") === "production";

  // Behind nginx (local reverse proxy) — trust the loopback proxy so req.ip / req.secure /
  // req.protocol reflect the real client via X-Forwarded-* instead of 127.0.0.1.
  app.getHttpAdapter().getInstance().set("trust proxy", "loopback");

  app.use(helmet());
  app.use(cookieParser());
  // AI Configuration can contain separate, long system prompts for the live-chat
  // widget and WhatsApp Assistant. Keep a finite limit, but allow both prompts to
  // be saved in one request instead of Express rejecting the default 100 KB body.
  app.useBodyParser("json", { limit: "1mb" });
  app.useBodyParser("urlencoded", { extended: true, limit: "1mb" });

  const developmentOrigins = isProduction
    ? []
    : [
        "http://localhost:3000",
        "http://localhost:3001",
        "http://localhost:5176",
        "http://127.0.0.1:3000",
        "http://127.0.0.1:3001",
        "http://127.0.0.1:5176",
      ];
  const configuredOrigins = [
    ...developmentOrigins,
    config.get<string>("APP_URL"),
    config.get<string>("WIDGET_URL"),
    ...(config.get<string>("CORS_ALLOWED_ORIGINS") ?? "").split(","),
  ]
    .map((origin) => origin?.trim())
    .filter((origin): origin is string => Boolean(origin));
  // SC-079b: only the dashboard origins may send cookies (credentials). Widget host sites
  // (SiteDomain), the widget origin and browser extensions get CORS without credentials.
  const credentialedOrigins = new Set(
    [
      ...developmentOrigins,
      config.get<string>("APP_URL"),
      ...(config.get<string>("CORS_ALLOWED_ORIGINS") ?? "").split(","),
    ]
      .map((origin) => origin?.trim())
      .filter((origin): origin is string => Boolean(origin))
      .map((origin) => parseOrigin(origin)?.origin ?? origin),
  );
  const allowedOrigins = new Set(
    configuredOrigins
      .map((origin) => parseOrigin(origin)?.origin ?? origin)
      .filter(Boolean),
  );
  const whatsappAssistantEnabled = Boolean(
    config.get<string>("EXTENSION_TOKEN_SECRET")?.trim() ||
      config.get<string>("WHATSAPP_ASSISTANT_API_KEY")?.trim() ||
      config.get<string>("CRM_API_KEY")?.trim(),
  );
  const publicKnowledgeEnabled = Boolean(config.get<string>("PUBLIC_KNOWLEDGE_API_KEY")?.trim());
  const chromeExtensionOriginPattern = /^chrome-extension:\/\/[a-p]{32}$/;

  const isOriginAllowed = async (origin: string): Promise<boolean> => {
    if (allowedOrigins.has(origin)) return true;
    if ((whatsappAssistantEnabled || publicKnowledgeEnabled) && chromeExtensionOriginPattern.test(origin)) return true;

    const parsedOrigin = parseOrigin(origin);
    if (!parsedOrigin) return false;

    const matchingDomain = await prisma.siteDomain.findFirst({
      where: { domain: { in: [parsedOrigin.host, parsedOrigin.hostname] } },
      select: { id: true },
    });
    if (matchingDomain) return true;

    const wildcardDomains = await prisma.siteDomain.findMany({
      where: { domain: { startsWith: "*." } },
      select: { domain: true },
    });
    return wildcardDomains.some((entry) => wildcardMatches(parsedOrigin.hostname, entry.domain.toLowerCase()));
  };

  app.enableCors((req, callback) => {
    const origin = req.headers.origin;
    if (!origin) return callback(null, { origin: true, credentials: false });
    isOriginAllowed(origin)
      .then((allowed) => callback(null, { origin: allowed, credentials: allowed && credentialedOrigins.has(origin) }))
      .catch(() => callback(null, { origin: false, credentials: false }));
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  // SC-079a: the API map (incl. admin endpoints) must not be public in production.
  // Opt in with ENABLE_SWAGGER=true; optionally protect with SWAGGER_USER / SWAGGER_PASSWORD.
  const swaggerEnv = {
    NODE_ENV: config.get<string>("NODE_ENV"),
    ENABLE_SWAGGER: config.get<string>("ENABLE_SWAGGER"),
    SWAGGER_USER: config.get<string>("SWAGGER_USER"),
    SWAGGER_PASSWORD: config.get<string>("SWAGGER_PASSWORD"),
  };
  if (isSwaggerEnabled(swaggerEnv)) {
    const swaggerAuth = createSwaggerBasicAuth(swaggerEnv);
    if (swaggerAuth) {
      app.use(["/api/docs", "/api/docs-json", "/api/docs-yaml"], swaggerAuth);
    } else if (isProduction) {
      console.warn("Swagger is enabled in production without SWAGGER_USER/SWAGGER_PASSWORD.");
    }
    const swaggerConfig = new DocumentBuilder()
      .setTitle("SolidChat AI API")
      .setDescription("Live chat customer service API for PT Solid Gold Berjangka")
      .setVersion("1.0")
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup("api/docs", app, document);
  }

  const port = config.get<number>("API_PORT") ?? 4000;
  await app.listen(port, process.env.API_BIND_HOST ?? "0.0.0.0");
  console.log(`SolidChat API listening on port ${port}`);
}

bootstrap();
