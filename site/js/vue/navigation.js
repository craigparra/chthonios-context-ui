import { defaultProfile } from '../config/config.js';

export function readRoute() {
  const values = Object.fromEntries(new URLSearchParams(location.hash.slice(1)));
  return { ...values, profile: values.profile || defaultProfile, section: values.section || 'namespaces' };
}

export function routeHref(values) {
  const parts = Object.entries(values).filter(([, value]) => value !== '' && value != null);
  return '#' + new URLSearchParams(parts).toString();
}
