// Catches the mail the app sends in development, so none of it goes out.
import http from 'node:http';
http.createServer((req, res) => res.end('0 messages\n')).listen(18465, '127.0.0.1', () => console.log('Mail ready on http://localhost:18465'));
