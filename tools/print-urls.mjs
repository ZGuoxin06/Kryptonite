/** 打印电脑端和手机端的访问地址：node tools/print-urls.mjs [port] */
const port = Number(process.argv[2]) || 5173;
try {
  const res = await fetch(`http://127.0.0.1:${port}/api/net`);
  const data = await res.json();
  console.log('');
  console.log(`电脑端：http://localhost:${port}`);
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
