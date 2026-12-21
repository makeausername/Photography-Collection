export function acceptsEnquiries(settings) {
  return !!(settings.email?.trim() || settings.wechat?.trim());
}
