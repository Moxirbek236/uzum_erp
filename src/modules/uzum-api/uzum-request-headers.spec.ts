import { createUzumHeaders } from './uzum-request-headers';

describe('createUzumHeaders', () => {
  it('seller kabineti uchun browser kontekst headerlarini va Bearer tokenni qo\'shadi', () => {
    const headers = createUzumHeaders({ token: 'test-token', contentType: 'application/json' });

    expect(headers.Accept).toContain('application/json');
    expect(headers['Accept-Language']).toContain('uz-UZ');
    expect(headers.Origin).toBe('https://seller.uzum.uz');
    expect(headers.Referer).toBe('https://seller.uzum.uz/');
    expect(headers['User-Agent']).toContain('Mozilla/5.0');
    expect(headers['x-iid']).toBeTruthy();
    expect(headers.Authorization).toBe('Bearer test-token');
    expect(headers['Content-Type']).toBe('application/json');
  });

  it('Cookie sessiyasini Bearer sifatida yubormaydi', () => {
    const headers = createUzumHeaders({ token: 'session=value; path=/' });
    expect(headers.Cookie).toBe('session=value; path=/');
    expect(headers.Authorization).toBeUndefined();
  });

  it('token berilmasa login uchun Authorizationni o\'zi belgilashga imkon beradi', () => {
    const headers = createUzumHeaders({ accept: 'application/json' });
    expect(headers.Authorization).toBeUndefined();
  });
});
