const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function fixShopNames() {
  const shops = await prisma.shop.findMany();
  console.log('Current shops:', shops.map(s => ({ id: s.uzumShopId, name: s.name })));

  const firstUser = await prisma.user.findFirst({
    where: { uzumToken: { not: null } },
  });
  if (!firstUser) return;
  const token = firstUser.uzumToken;
  
  const headers = { 'Accept': 'application/json' };
  if (token.includes('=')) headers['Cookie'] = token;
  else headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch('https://api-seller.uzum.uz/api/seller/shop/', { headers });
  if (res.ok) {
    const data = await res.json();
    for (const apiShop of data) {
      if (apiShop.id && apiShop.shopTitle) {
        await prisma.shop.updateMany({
          where: { uzumShopId: apiShop.id },
          data: { name: apiShop.shopTitle }
        });
        console.log(`Updated shop ${apiShop.id} to name: ${apiShop.shopTitle}`);
      }
    }
  }
}

fixShopNames().then(() => process.exit(0));
