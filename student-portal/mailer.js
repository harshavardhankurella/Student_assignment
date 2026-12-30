
const tls = require('tls');
function sendMail(to, subject, text) {
  const { SMTP_USER: user, SMTP_PASS: pass } = process.env;
  const b64 = (s) => Buffer.from(s).toString('base64');
  return new Promise((resolve, reject) => {
    const socket = tls.connect(465, 'smtp.gmail.com', { servername: 'smtp.gmail.com' });
    const steps = [
      [220, 'EHLO localhost'],
      [250, 'AUTH LOGIN'],
      [334, b64(user)],
      [334, b64((pass || '').replace(/\s/g, ''))],
      [235, `MAIL FROM:<${user}>`],
      [250, `RCPT TO:<${to}>`],
      [250, 'DATA'],
      [354, `From: Student Portal <${user}>\r\nTo: ${to}\r\nSubject: ${subject}\r\n\r\n${text}\r\n.`],
      [250, 'QUIT'],
    ];
    let buffer = '';
    socket.setTimeout(15000, () => socket.destroy(new Error('Email server timed out')));
    socket.on('error', reject);
    socket.on('close', () => reject(new Error('Email connection closed')));
    socket.on('data', (chunk) => {
      buffer += chunk;
      // A reply is complete when its last line looks like "250 text"
      if (!/(^|\n)\d{3} [^\n]*\r\n$/.test(buffer)) return;
      const code = Number(buffer.trim().split('\n').pop().slice(0, 3));
      buffer = '';
      const step = steps.shift();
      if (!step) return;
      if (code !== step[0]) return socket.destroy(new Error('Email refused with code ' + code));
      socket.write(step[1] + '\r\n');
      if (!steps.length) { resolve(); socket.end(); }
    });
  });
}
module.exports = { sendMail };