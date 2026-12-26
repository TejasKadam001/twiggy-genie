// Runs before the server reads its settings. Netlify provides the address of the site.
const env = process.env;
env.NODE_ENV ??= 'production';
env.SERVERLESS = 'true';
env.PUBLIC_URL ??= env.URL ?? '';
export {};
