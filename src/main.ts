import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ApiKeyGuard } from "./auth/api-key/api-key.guard";

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Apply global API key guard
  app.useGlobalGuards(new ApiKeyGuard());

  await app.listen(process.env.PORT ?? 3000);
}
bootstrap();

// Init base build out
// import { NestFactory } from '@nestjs/core';
// import { AppModule } from './app.module';
//
// async function bootstrap() {
//   const app = await NestFactory.create(AppModule);
//   await app.listen(process.env.PORT ?? 3000);
// }
// bootstrap();
