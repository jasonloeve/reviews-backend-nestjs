# reviews-mvp-backend (TypeScript / NestJS + Prisma)

This repository skeleton contains the backend MVP for the reviews service with multi-tenant support, basic review submission/read endpoints, and syndication-ready data model. It is intentionally minimal but complete enough to run locally with Docker.

---

## What’s included

- `prisma/schema.prisma` — Prisma schema for tenants, products, product_identities, reviews, api keys
- `sql/rls.sql` — Postgres RLS example to enforce tenant isolation
- `src/main.ts` — NestJS bootstrap
- `src/app.module.ts` — Module wiring
- `src/common/tenant.middleware.ts` — sets DB session tenant (simulated)
- `src/prisma/prisma.service.ts` — Prisma client wrapper that sets `app.tenant_id` per request
- `src/reviews/reviews.module.ts` — Reviews controller & service
- `src/reviews/dto/*.ts` — DTOs for create/read
- `src/auth/api-key.guard.ts` — simple API key guard for tenant-scoped requests
- `Dockerfile` and `docker-compose.yml` for local dev with Postgres
- `.env.example` with required env vars
- `README.md` with run instructions and next steps

---

Below are the important files. Use this as the canonical project source.

---

## prisma/schema.prisma

```prisma
// prisma/schema.prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

model Tenant {
  id        String   @id @default(uuid())
  name      String
  slug      String   @unique
  apiKeys   ApiKey[]
  products  Product[]
  createdAt DateTime @default(now())
}

model ApiKey {
  id        String   @id @default(uuid())
  tenant    Tenant   @relation(fields: [tenantId], references: [id])
  tenantId  String
  keyHash   String
  revoked   Boolean  @default(false)
  createdAt DateTime @default(now())
}

model Product {
  id          String   @id @default(uuid())
  tenant      Tenant   @relation(fields: [tenantId], references: [id])
  tenantId    String
  title       String
  handle      String?
  identities  ProductIdentity[]
  reviews     Review[]
  createdAt   DateTime @default(now())
}

model ProductIdentity {
  id         String  @id @default(uuid())
  tenant     Tenant  @relation(fields: [tenantId], references: [id])
  tenantId   String
  product    Product @relation(fields: [productId], references: [id])
  productId  String
  type       String
  value      String

  @@unique([tenantId, type, value])
}

model Review {
  id                    String   @id @default(uuid())
  tenant                Tenant   @relation(fields: [tenantId], references: [id])
  tenantId              String
  product               Product  @relation(fields: [productId], references: [id])
  productId             String
  rating                Int
  title                 String?
  body                  String
  authorName            String?
  authorEmailHash       String?
  status                String   @default("pending")
  syndicatedFromTenant  String?  // nullable: where it came from
  createdAt             DateTime @default(now())
}
```

---

## sql/rls.sql

```sql
-- sql/rls.sql
-- Example RLS policy. Run as a superuser to enable on the 'reviews' table.

ALTER TABLE reviews ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_reviews ON reviews
  USING (tenant_id = current_setting('app.tenant_id')::uuid);

-- You would repeat for other tenant-scoped tables (products, product_identities)
```

---

## src/main.ts

```ts
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import helmet from 'helmet';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.use(helmet());
  app.enableCors();
  await app.listen(process.env.PORT ? Number(process.env.PORT) : 3333);
  console.log('Listening on', await app.getUrl());
}
bootstrap();
```

---

## src/app.module.ts

```ts
import { Module, NestModule, MiddlewareConsumer } from '@nestjs/common';
import { ReviewsModule } from './reviews/reviews.module';
import { PrismaModule } from './prisma/prisma.module';
import { TenantMiddleware } from './common/tenant.middleware';

@Module({
  imports: [PrismaModule, ReviewsModule],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(TenantMiddleware).forRoutes('*');
  }
}
```

---

## src/common/tenant.middleware.ts

```ts
import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';

@Injectable()
export class TenantMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    // For the MVP we'll accept tenant via header: x-tenant-id
    // In production you'd map apiKey->tenant and set a DB session var
    const tenantId = req.headers['x-tenant-id'] as string | undefined;
    if (tenantId) {
      // attach to req for later use
      (req as any).tenantId = tenantId;
    }
    next();
  }
}
```

---

## src/prisma/prisma.module.ts

```ts
import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';

@Global()
@Module({ providers: [PrismaService], exports: [PrismaService] })
export class PrismaModule {}
```

---

## src/prisma/prisma.service.ts

```ts
import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit {
  async onModuleInit() {
    await this.$connect();
  }

  // setTenant should be called per-request to set a Postgres session var for RLS
  async setTenant(tenantId?: string) {
    if (!tenantId) return;
    // note: this uses a raw query to set the Postgres setting for the connection
    await this.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
  }
}
```

---

## src/auth/api-key.guard.ts

```ts
import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import * as crypto from 'crypto';

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(private prisma: PrismaService) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const apiKey = req.headers['x-api-key'] as string | undefined;
    if (!apiKey) throw new UnauthorizedException('Missing API key');

    // For MVP: we store hashed keys in DB. We'll hash incoming key and find it.
    const hash = crypto.createHash('sha256').update(apiKey).digest('hex');
    const key = await this.prisma.apiKey.findUnique({ where: { keyHash: hash } as any, include: { tenant: true } as any }).catch(() => null);
    if (!key || key.revoked) throw new UnauthorizedException('Invalid API key');

    // attach tenant id to request and set DB session var
    req.tenantId = key.tenantId;
    await this.prisma.setTenant(key.tenantId);
    return true;
  }
}
```

---

## src/reviews/reviews.module.ts

```ts
import { Module } from '@nestjs/common';
import { ReviewsService } from './reviews.service';
import { ReviewsController } from './reviews.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { ApiKeyGuard } from '../auth/api-key.guard';

@Module({
  imports: [PrismaModule],
  controllers: [ReviewsController],
  providers: [ReviewsService, ApiKeyGuard],
})
export class ReviewsModule {}
```

---

## src/reviews/reviews.controller.ts

```ts
import { Controller, Get, Post, Body, Query, Req, UseGuards } from '@nestjs/common';
import { ReviewsService } from './reviews.service';
import { CreateReviewDto } from './dto/create-review.dto';
import { ApiKeyGuard } from '../auth/api-key.guard';

@Controller('v1')
export class ReviewsController {
  constructor(private svc: ReviewsService) {}

  // Public read: allow tenant via query (or use domain mapping in prod)
  @Get('public/reviews')
  async publicReviews(@Query('tenant') tenant: string, @Query('productId') productId: string, @Query('page') page = '1') {
    return this.svc.getPublicReviews({ tenantId: tenant, productId, page: Number(page) });
  }

  @UseGuards(ApiKeyGuard)
  @Post('reviews')
  async createReview(@Body() dto: CreateReviewDto, @Req() req: any) {
    // tenant set by ApiKeyGuard
    return this.svc.createReview(req.tenantId, dto);
  }
}
```

---

## src/reviews/reviews.service.ts

```ts
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateReviewDto } from './dto/create-review.dto';

@Injectable()
export class ReviewsService {
  constructor(private prisma: PrismaService) {}

  async getPublicReviews({ tenantId, productId, page = 1 }: { tenantId: string; productId: string; page?: number }) {
    // For public route we set tenant for that request (MVP simplification)
    await this.prisma.setTenant(tenantId);
    const perPage = 10;
    const reviews = await this.prisma.review.findMany({ where: { productId }, take: perPage, skip: (page - 1) * perPage, orderBy: { createdAt: 'desc' } });
    const count = await this.prisma.review.count({ where: { productId } });
    const avg = await this.prisma.review.aggregate({ where: { productId }, _avg: { rating: true } });
    return { reviews, count, avgRating: avg._avg.rating };
  }

  async createReview(tenantId: string, dto: CreateReviewDto) {
    // tenantId already set in DB session by guard, but ensure it's present
    await this.prisma.setTenant(tenantId);
    const r = await this.prisma.review.create({ data: {
      tenantId,
      productId: dto.productId,
      rating: dto.rating,
      title: dto.title,
      body: dto.body,
      authorName: dto.authorName,
      authorEmailHash: dto.authorEmail ? require('crypto').createHash('sha256').update(dto.authorEmail.toLowerCase().trim()).digest('hex') : null,
      status: 'pending'
    }});
    // TODO: push event to queue for moderation/enrichment
    return r;
  }
}
```

---

## src/reviews/dto/create-review.dto.ts

```ts
export class CreateReviewDto {
  productId: string;
  rating: number;
  title?: string;
  body: string;
  authorName?: string;
  authorEmail?: string;
}
```

---

## .env.example

```
DATABASE_URL=postgresql://postgres:postgres@db:5432/reviews
PORT=3333
```

---

## Dockerfile

```dockerfile
FROM node:20-alpine
WORKDIR /usr/src/app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
EXPOSE 3333
CMD ["node", "dist/main.js"]
```

---

## docker-compose.yml

```yaml
version: '3.8'
services:
  db:
    image: postgres:15
    environment:
      POSTGRES_PASSWORD: postgres
      POSTGRES_DB: reviews
    ports:
      - 5432:5432
    volumes:
      - dbdata:/var/lib/postgresql/data
  app:
    build: .
    depends_on:
      - db
    environment:
      DATABASE_URL: postgres://postgres:postgres@db:5432/reviews
      PORT: 3333
    ports:
      - 3333:3333
volumes:
  dbdata:
```

---

## README.md (quick steps)

```md
# reviews-mvp-backend

## Quick start (local)

1. copy .env.example to .env
2. docker compose up --build
3. inside container or your host run migrations:
   - npx prisma migrate dev --name init
4. seed tenants / api keys using prisma or via simple script
5. call endpoints

Public read example:
GET http://localhost:3333/v1/public/reviews?tenant=<TENANT_ID>&productId=<PRODUCT_ID>

Create review (private):
POST http://localhost:3333/v1/reviews
Headers: x-api-key: <API_KEY>
Body: {
  "productId": "<PRODUCT_ID>",
  "rating": 5,
  "body": "Great!"
}
```

---

## Next steps I can implement for you now (pick any):
- Seed script to create tenant + api key + product for smoke tests
- Add moderation worker (BullMQ + Redis) and auto-moderation rules
- Add RLS SQL and helper script to enable policies automatically
- Build Postman / HTTP collection for the endpoints
- Add OpenAPI spec (Swagger) and tests

---

> Notes:
> - This skeleton intentionally simplifies API key lookup by storing `keyHash` and matching; in production use salted KDF and rotate keys.
> - The public read endpoint is tenant-scoped via query param for MVP only; in production use referer/domain mapping + signed short TTL tokens to prevent abuse.
> - Syndication features (product identity mapping, syndicated_from_tenant fields) are present in DB schema but will need mapping endpoints and background jobs.
> 
> 
> 
> 
> 
> 
> 
> Next steps:
1. Run prisma dev to start a local Prisma Postgres server.
2. Define models in the schema.prisma file.
3. Run prisma migrate dev to migrate your local Prisma Postgres database.
4. Tip: Explore how you can extend the ORM with scalable connection pooling, global caching, and a managed serverless Postgres database. Read: https://pris.ly/cli/beyond-orm

More information in our documentation:
https://pris.ly/d/getting-started



