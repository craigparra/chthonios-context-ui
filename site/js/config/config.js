// Profile IDs appear in shared links. Keep them stable across deployments.
export const profiles = {
  primary: { name: 'Chthonios IAC', base: '/iac' },
};
const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
if (local) {
  profiles.local = { name: 'Local IAC', base: 'http://localhost:8080/iac' };
  profiles.demo = { name: 'Demo stack', base: 'http://127.0.0.1:18080/iac' };
}
export const defaultProfile = local && location.port !== '8080' ? 'local' : 'primary';
// A canary is a public server that sleeps. Each wake starts from its image again.
export const canaryNotice = hostname => /^chth-([a-z]+-)?canary\./.test(hostname)
  ? 'This is a canary. It sleeps when nobody uses it, and then loses everything written to it.' : null;
export const bootConfig = { logging: { level: { '/': 'warn' } } };
