import { PrismaClient } from '@prisma/client';
import * as crypto from 'crypto';

const prisma = new PrismaClient();

async function main() {
  // 1. Create a Tenant
  const tenant = await prisma.tenant.upsert({
    where: { slug: 'hairhouse' },
    update: {},
    create: {
      name: 'HairHouse',
      slug: 'hairhouse',
    },
  });

  // 2. Create an API Key
  const apiKeyRaw = 'dev-test-key';
  const apiKeyHash = crypto.createHash('sha256').update(apiKeyRaw).digest('hex');

  await prisma.apiKey.upsert({
    where: { keyHash: apiKeyHash },
    update: {},
    create: {
      tenantId: tenant.id,
      keyHash: apiKeyHash,
    },
  });

  // 3. Create a Product
  const product = await prisma.product.create({
    data: {
      tenantId: tenant.id,
      title: 'Shampoo Deluxe',
      handle: 'shampoo-deluxe',
    },
  });

  // 4. Create a Product Identity (e.g. Shopify product ID)
  await prisma.productIdentity.create({
    data: {
      tenantId: tenant.id,
      productId: product.id,
      type: 'shopify',
      value: 'gid://shopify/Product/123456789',
    },
  });

  // 5. Create a Review
  await prisma.review.create({
    data: {
      tenantId: tenant.id,
      productId: product.id,
      rating: 5,
      title: 'Amazing product!',
      body: 'This shampoo made my hair feel great.',
      authorName: 'Jane Doe',
      authorEmailHash: crypto.createHash('md5').update('jane@example.com').digest('hex'),
      status: 'approved',
    },
  });

  console.log('✅ Seeded tenant, apiKey, product, identity, and review');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
