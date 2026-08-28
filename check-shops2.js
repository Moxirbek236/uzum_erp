async function testEndpoints() {
  const username = 'moxirbekmoxirbek29@gmail.com';
  const password = 'sjtmsimram10';
  
  const payload = new URLSearchParams({
    grant_type: 'password',
    username: username,
    password: password,
    client_id: 'b2b-front'
  });

  const loginRes = await fetch('https://api-seller.uzum.uz/api/oauth/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': 'Basic YjJiLWZyb250OmNsaWVudFNlY3JldA==',
      'User-Agent': 'Mozilla/5.0',
      'Origin': 'https://seller.uzum.uz',
      'Referer': 'https://seller.uzum.uz/',
      'Accept': 'application/json'
    },
    body: payload.toString()
  });
  
  if (!loginRes.ok) {
    console.error('Login failed', loginRes.status);
    return;
  }
  
  const data = await loginRes.json();
  const token = data.access_token;
  console.log('Got token');
  
  const headers = { 'Authorization': `Bearer ${token}` };
  
  const urls = [
    'https://api.uzum.uz/api/seller/shop/',
    'https://api-seller.uzum.uz/api/seller/shop/',
    'https://api-seller.uzum.uz/api/seller/shop'
  ];
  
  for (const url of urls) {
    console.log(`\nFetching ${url}...`);
    try {
      const res = await fetch(url, { headers });
      console.log('Status:', res.status);
      const text = await res.text();
      console.log('Response:', text.substring(0, 300));
    } catch(e) {
      console.error(e);
    }
  }
}

testEndpoints();
