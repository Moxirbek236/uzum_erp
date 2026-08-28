const { Pool } = require('pg');

const pool = new Pool({
  connectionString: 'postgresql://postgres:sjtmsimram10@localhost:5432/uzum_seller_erp?schema=public'
});

async function run() {
  const res = await pool.query('SELECT * FROM "Shop"');
  console.log('Shops in DB:', res.rows.map(r => ({id: r.uzumShopId, name: r.name})));
  
  // Hardcode update for the two shops I know: 88415 and 91510
  // Wait, I should fetch from Uzum API first
  
  const tokenRes = await pool.query('SELECT "uzumToken" FROM "User" WHERE "uzumToken" IS NOT NULL LIMIT 1');
  if (tokenRes.rows.length === 0) return;
  const token = tokenRes.rows[0].uzumToken;
  
  const headers = { 'Accept': 'application/json' };
  if (token.includes('=')) headers['Cookie'] = token;
  else headers['Authorization'] = `Bearer ${token}`;

  const fetch = require('node-fetch'); // or global fetch
  const apiRes = await fetch('https://api-seller.uzum.uz/api/seller/shop/', { headers });
  if (apiRes.ok) {
    const data = await apiRes.json();
    for (const shop of data) {
      if (shop.id && shop.shopTitle) {
        await pool.query('UPDATE "Shop" SET name = $1 WHERE "uzumShopId" = $2', [shop.shopTitle, shop.id]);
        console.log(`Updated shop ${shop.id} to ${shop.shopTitle}`);
      }
    }
  } else {
    console.log('Failed to fetch shops', apiRes.status);
  }
  
  const res2 = await pool.query('SELECT * FROM "Shop"');
  console.log('Shops after update:', res2.rows.map(r => ({id: r.uzumShopId, name: r.name})));
}

run().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
