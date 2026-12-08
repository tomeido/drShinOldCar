module.exports = {
    apps: [{
        name: 'drshin-oldcar',
        cwd: __dirname,
        script: 'server.js',
        interpreter: process.execPath,
        node_args: '--env-file-if-exists=.env',
        instances: 1,
        exec_mode: 'fork',
        autorestart: true,
        restart_delay: 3000,
        max_memory_restart: '160M',
        env: { NODE_ENV: 'production', HOST: '127.0.0.1', PORT: '3010' },
        time: true,
        kill_timeout: 4000
    }]
};
