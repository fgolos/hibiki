import { createServer } from 'node:https';
import { readFile } from 'node:fs/promises';

export async function listenDevelopmentServers(handler, { address, port, keyPath, certPath }) {
  if (!address || !Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof keyPath !== 'string' || typeof certPath !== 'string')
    throw new Error('Local HTTPS configuration is incomplete');
  const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)]);
  const servers = [address, '127.0.0.1'].map(() =>
    createServer({ key, cert, minVersion: 'TLSv1.2' }, handler));
  try {
    for (const [index, server] of servers.entries()) {
      await new Promise((resolve, reject) => {
        const onError = error => {
          server.off('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, index === 0 ? address : '127.0.0.1');
      });
    }
  } catch (error) {
    await Promise.all(servers.filter(server => server.listening).map(server =>
      new Promise(resolve => server.close(resolve))
    ));
    throw error;
  }
  return {
    servers,
    async close() {
      await Promise.all(servers.map(server =>
        new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
      ));
    }
  };
}
