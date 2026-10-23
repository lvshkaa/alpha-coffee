// Демо-провайдер: показывает путь оплаты без реальных денег. Для показа клиенту.
// Включён по умолчанию (PAYMENT_PROVIDER=mock). В боевом режиме замените на настоящего.
module.exports = {
  name: 'mock',
  label: 'Kaspi · демо',

  // Возвращает ссылку, на которую отправляем клиента для оплаты.
  // Путь на нашем же сайте: так демо-оплата работает и локально по http, и на https.
  async createPayment(order) {
    return { url: `/pay-mock.html?t=${order.token}`, externalId: 'mock-' + order.token };
  },

  // Демо не получает уведомлений от банка: оплату подтверждает страница pay-mock.html.
  async handleWebhook() {
    throw new Error('mock provider has no webhook');
  }
};
