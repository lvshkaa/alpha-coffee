// Платёжный провайдер для автотестов: уведомления подписаны HMAC, как у настоящих провайдеров.
// Подключается только при NODE_ENV=test через TEST_PAYMENT_PROVIDER_FILE.
const crypto = require('crypto');
const SECRET = 'test-secret';
const sign = raw => crypto.createHmac('sha256', SECRET).update(raw).digest('hex');

module.exports = {
  name: 'signed',
  label: 'Kaspi',
  sign,
  async createPayment(order) {
    return { url: 'https://pay.example.test/kaspi/' + order.token, externalId: 'ext-' + order.token };
  },
  async handleWebhook(req, raw) {
    const got = String(req.headers['x-signature'] || ''), want = sign(raw);
    if (got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) throw new Error('неверная подпись');
    const b = JSON.parse(raw);
    return { token: b.order, paid: b.status === 'paid', amount: b.amount, currency: b.currency, externalId: b.payment_id, eventId: b.event_id };
  }
};
