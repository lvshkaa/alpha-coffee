// Настройки фронта. На сайте API на том же адресе.
// В приложении для магазинов (этап 2, Capacitor) этот файл подменяется при сборке:
//   window.DS_CONFIG = { api: 'https://alpha-coffee-demo.onrender.com', app: true };
// app: true — вход в клуб держится на токене (cookie сайта приложению недоступна), service worker не нужен.
window.DS_CONFIG = window.DS_CONFIG || { api: '', app: false };
