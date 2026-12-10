// Profile IDs appear in shared links. Keep them stable across deployments.
export const profiles = {
  primary: { name: 'Chthonios IAC', base: '/iac' },
};
const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
if (local) profiles.local = { name: 'Local IAC', base: 'http://localhost:8080/iac' };
export const defaultProfile = local && location.port !== '8080' ? 'local' : 'primary';
export const bootConfig = { logging: { level: { '/': 'warn' } } };
