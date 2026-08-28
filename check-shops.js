const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function checkShops() {
  const firstUser = await prisma.user.findFirst({
    where: { uzumToken: { not: null } },
  });
  if (!firstUser) {
    console.log('No user with uzumToken found');
    return;
  }
  
  const token = firstUser.uzumToken;
  const headers = {
    'Accept': 'application/json',
  };
  if (token.includes('=')) {
    headers['Cookie'] = token;
  } else {
    headers['Authorization'] = `Bearer ${token}`;
  }

  // Check the new endpoint
  console.log('Fetching from https://api-seller.uzum.uz/api/seller/shop/ ...');
  try {
    const res = await fetch('https://api-seller.uzum.uz/api/seller/shop/', { headers });
    console.log('Status:', res.status);
    const text = await res.text();
    console.log('Response:', text.substring(0, 500));
  } catch(e) {
    console.error('Error:', e);
  }
  
  // Try without trailing slash
  console.log('Fetching from https://api-seller.uzum.uz/api/seller/shop ...');
  try {
    const res2 = await fetch('https://api-seller.uzum.uz/api/seller/shop', { headers });
    console.log('Status:', res2.status);
    const text2 = await res2.text();
    console.log('Response:', text2.substring(0, 500));
  } catch(e) {
    console.error('Error:', e);
  }
}

checkShops().then(() => process.exit(0));
