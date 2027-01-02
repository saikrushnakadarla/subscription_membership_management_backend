/**
 * PM2 process file for the MemberHub backend API.
 *
 *   npm install -g pm2
 *   pm2 start ecosystem.config.cjs                 # development (.env)
 *   pm2 start ecosystem.config.cjs --env production
 *   pm2 logs memberhub-api
 *   pm2 restart memberhub-api
 *   pm2 stop memberhub-api
 *
 * Logs are written to ./logs/out.log and ./logs/error.log.
 * Database / JWT / seed settings are read from .env (see .env.example).
 */
module.exports = {
  apps: [
    {
      name: 'memberhub-api',
      script: './server.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      watch: false,
      autorestart: true,
      max_memory_restart: '300M',
      out_file: './logs/out.log',
      error_file: './logs/error.log',
      merge_logs: true,
      time: true,
      env: {
        NODE_ENV: 'development',
        PORT: 5000,
      },
      env_production: {
        NODE_ENV: 'production',
        PORT: 5000,
      },
    },
  ],
};
