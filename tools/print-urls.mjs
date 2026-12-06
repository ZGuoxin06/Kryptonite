/** 打印电脑端和手机端的访问地址：node tools/print-urls.mjs [port] */
const port = Number(process.argv[2]) || 5173;
try {
  const res = await fetch(`http://127.0.0.1:${port}/api/net`);
  const data = await res.json();
  const ips = (Array.isArray(data.ips) ? data.ips : []).filter((ip) => ip && ip !== '127.0.0.1');
  const lanIp = data.preferred || ips[0];
  console.log('');
  console.log(`电脑端：http://localhost:${port}`);
  if (lanIp) {
    console.log(`局域网：http://${lanIp}:${port}/`);
    console.log('（同一 Wi-Fi / 局域网的人直接打开这个地址即可，不需要下载仓库）');
    const extraIps = ips.filter((ip) => ip !== lanIp && /^(192\.168\.|10\.)/.test(ip));
    if (extraIps.length) console.log(`其他网卡：${extraIps.map((ip) => `http://${ip}:${port}/`).join('  ')}`);
  }
  if (data.publicUrl) {
    console.log(`手机端：${data.publicUrl}/phone.html`);
    console.log('（公网隧道已建立，手机无需连接同一 Wi-Fi）');
  } else if (data.https) {
    console.log(`手机端：https://${data.preferred || '127.0.0.1'}:${data.httpsPort}/phone.html`);
    console.log('（手机需与电脑在同一 Wi-Fi；首次访问需信任自签证书）');
  } else {
    console.log('手机端：HTTPS 未就绪，暂时无法使用体感手柄。');
  }
  console.log('');
} catch (err) {
  console.error(`无法读取服务地址：${err.message}`);
  process.exitCode = 1;
}
