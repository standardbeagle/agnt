// A sloppy upstream: serves a page on PORT, starts a long-lived child of its
// own (a stand-in for a dotnet host or a Vite server) and, on SIGTERM, exits
// WITHOUT stopping that child. Stopping only this process's pid would orphan
// the child; stopping the process group does not.
//   STUBBORN=1  ignore SIGTERM altogether (the group must be SIGKILLed).
import http from 'node:http';
import {spawn} from 'node:child_process';

process.on('SIGTERM', () => {
  if (process.env.STUBBORN === '1') return;
  server.close();
  process.exit(0);
});
const server = http.createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  res.end('<!doctype html><title>fixture</title><body><button id="b">fixture</button></body>');
}).listen(Number(process.env.PORT || 0), '127.0.0.1');
// Announced last, once the SIGTERM handler is in place.
const kid = spawn('sleep', ['600'], {stdio: 'ignore'});
process.stdout.write(`upstream child ${kid.pid}\n`);
