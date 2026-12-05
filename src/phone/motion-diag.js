/**
 * 体感可用性诊断 —— 纯函数，不碰 DOM，可用 node 直接测。
 *
 * 三种阻断来源分开报：
 *   insecure 非 secure context（http 页面）。新版 Chrome/Edge 在 http 下
 *            直接隐藏 DeviceMotionEvent（接口按 SecureContext 暴露），
 *            所以必须优先判 insecure，否则会误报成「换浏览器」→ 换 https
 *   no-api   secure 页面仍没有 DeviceMotionEvent（多为厂商自带浏览器阉割）→ 换 Chrome
 *   ready    接口和安全上下文都满足，继续走权限/监听流程
 * requestPermission 被拒或超时用 denied 文案。
 */

export const MOTION_TEXT = {
  'no-api': {
    title: '此浏览器无运动传感器接口',
    note: 'HTTPS 下仍然没有 DeviceMotion 接口，多为厂商自带浏览器阉割。请换 Chrome / Edge 打开本页。触摸和按钮仍可出招。',
  },
  insecure: {
    title: '需要 HTTPS 打开',
    note: '当前是 http 页面，浏览器不会向网页提供运动传感器（新版 Chrome 连 DeviceMotionEvent 都会隐藏）。点顶部横幅改用 HTTPS 地址；自签证书在警告页点「高级 → 继续前往」。',
  },
  denied: {
    title: '权限被拒绝，检查设置',
    note: '授权被拒绝或超时。请在浏览器「网站设置 → 运动与方向传感器」里允许本页，刷新后重新点「开启体感」。',
  },
  nosensor: {
    title: '未收到传感器数据',
    note: '设备可能没有运动传感器，或被系统禁用。触摸和按钮仍可出招。',
  },
};

export function diagnoseMotion({ secure, hasApi }) {
  if (!secure) return 'insecure';
  if (!hasApi) return 'no-api';
  return 'ready';
}
