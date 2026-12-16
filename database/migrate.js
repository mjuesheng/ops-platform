/**
 * 数据库迁移脚本
 *
 * 用法:
 *   node database/migrate.js --env=prod   # 执行生产环境迁移 (dfx_ops_console)
 *   node database/migrate.js --env=debug  # 执行调试环境迁移 (dfx_ops_console_debug)
 *   node database/migrate.js --env=debug --status  # 查看迁移状态
 *   node database/migrate.js --env=prod --dry       # 预览待执行的迁移（不实际执行）
 *
 * 依赖:
 *   - mysql2
 *   - config/index.js (读取 database.yaml 中的数据库配置)
 */

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

// 加载项目配置
const config = require('../config');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');
const MIGRATION_LOCK_TABLE = 'migration_lock';

// 解析命令行参数和环境变量
const args = process.argv.slice(2);
const isProd = args.includes('--env=prod') || process.env.OPS_ENV === 'prod';
const isDry = args.includes('--dry');
const isStatus = args.includes('--status');

// 设置 debugMode 以读取正确的数据库配置
// 注意: migrate.js 被 server.js require 时，不应覆盖已设置的 debugMode
// 只有直接运行 migrate.js 时才需要设置
const isDebugArg = args.includes('--env=debug');
if (isDebugArg) {
    config.setDebugMode(true);
} else if (process.env.OPS_ENV === 'prod') {
    config.setDebugMode(false);
}
// 生产模式（默认）使用 false

/**
 * 获取数据库连接配置
 */
function getDbConfig() {
    const dbConfig = config.loadDatabaseConfig();
    const platformDb = dbConfig.platform_db || {};

    if (isProd) {
        return platformDb.production || platformDb;
    } else {
        // debug 模式或默认
        return platformDb.debug || platformDb.production || platformDb;
    }
}

/**
 * 连接数据库
 */
async function connectDb() {
    const dbConfig = getDbConfig();

    console.log(`[迁移] 连接数据库: ${dbConfig.database}@${dbConfig.host}:${dbConfig.port}`);

    const connection = await mysql.createConnection({
        host: dbConfig.host,
        port: dbConfig.port,
        user: dbConfig.user,
        password: dbConfig.password,
        database: dbConfig.database,
        charset: dbConfig.charset || 'utf8mb4',
        multipleStatements: true
    });

    return connection;
}

/**
 * 初始化 migration_lock 表
 */
async function initMigrationLockTable(conn) {
    const sql = `
        CREATE TABLE IF NOT EXISTS ${MIGRATION_LOCK_TABLE} (
            id INT PRIMARY KEY AUTO_INCREMENT,
            filename VARCHAR(128) NOT NULL UNIQUE,
            executed_at DATETIME DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `;
    await conn.query(sql);
    console.log(`[迁移] migration_lock 表已就绪`);
}

/**
 * 检查数据库是否为新建（没有任何表或 migration_lock 已有记录）
 * 对于已有数据的数据库，自动标记已执行的迁移
 */
async function markExistingTablesAsMigrated(conn) {
    const [existingRows] = await conn.query(
        `SELECT filename FROM ${MIGRATION_LOCK_TABLE}`
    );

    if (existingRows.length > 0) {
        // 已有迁移记录，无需处理
        return;
    }

    // 检查数据库中是否有其他表（判断是否为已有数据库）
    const [tables] = await conn.query(
        `SELECT COUNT(*) as cnt FROM information_schema.tables WHERE table_schema = DATABASE()`
    );

    if (tables[0].cnt > 0) {
        // 已有数据的数据库，标记 001_init.sql 为已执行
        await conn.query(
            `INSERT IGNORE INTO ${MIGRATION_LOCK_TABLE} (filename) VALUES (?)`,
            ['001_init.sql']
        );
        console.log('[迁移] 检测到已有数据库，标记 001_init.sql 为已执行');
    }
}

/**
 * 获取已执行的迁移列表
 */
async function getExecutedMigrations(conn) {
    const [rows] = await conn.query(`SELECT filename FROM ${MIGRATION_LOCK_TABLE}`);
    return new Set(rows.map(r => r.filename));
}

/**
 * 获取 migrations 目录下的所有迁移文件
 */
function getMigrationFiles() {
    if (!fs.existsSync(MIGRATIONS_DIR)) {
        return [];
    }

    return fs.readdirSync(MIGRATIONS_DIR)
        .filter(f => f.endsWith('.sql'))
        .sort((a, b) => {
            // 字典序排序，文件名即顺序
            return a.localeCompare(b);
        });
}

/**
 * 执行迁移
 */
async function runMigrations() {
    const conn = await connectDb();

    try {
        await initMigrationLockTable(conn);
        await markExistingTablesAsMigrated(conn);
        const executed = await getExecutedMigrations(conn);
        const files = getMigrationFiles();

        if (files.length === 0) {
            console.log('[迁移] 没有找到迁移文件');
            return;
        }

        console.log(`[迁移] 共 ${files.length} 个迁移文件，已执行 ${executed.size} 个`);

        let executedCount = 0;
        let skippedCount = 0;

        for (const file of files) {
            if (executed.has(file)) {
                console.log(`[跳过] ${file} (已执行)`);
                skippedCount++;
                continue;
            }

            console.log(`[执行] ${file}`);

            if (isDry) {
                console.log(`[预览] 将执行上述迁移（dry模式不实际执行）`);
                continue;
            }

            const filePath = path.join(MIGRATIONS_DIR, file);
            const sql = fs.readFileSync(filePath, 'utf8');

            try {
                await conn.query(sql);
                await conn.query(
                    `INSERT IGNORE INTO ${MIGRATION_LOCK_TABLE} (filename) VALUES (?)`,
                    [file]
                );
                console.log(`[完成] ${file}`);
                executedCount++;
            } catch (err) {
                // 幂等冲突跳过：
                //   - "Duplicate column name" — 列已存在
                //   - "Duplicate key name"   — 索引已存在（迁移文件用 ALTER TABLE ADD INDEX，
                //     MySQL 不支持 ADD INDEX IF NOT EXISTS，迁移文件常用 INFORMATION_SCHEMA
                //     预检查，但若历史上手动执行过部分 SQL 仍会冲突）
                // 判定为幂等冲突时标记迁移为已执行，避免服务反复重启陷入死循环
                const isIdempotentConflict = err.message && (
                    err.message.includes('Duplicate column name') ||
                    err.message.includes('Duplicate key name')
                );
                if (isIdempotentConflict) {
                    const kind = err.message.includes('Duplicate column name') ? '列' : '索引';
                    console.log(`[跳过] ${file} (${kind}已存在)`);
                    await conn.query(
                        `INSERT IGNORE INTO ${MIGRATION_LOCK_TABLE} (filename) VALUES (?)`,
                        [file]
                    );
                    executedCount++;
                    continue;
                }
                console.error(`[错误] ${file} 执行失败: ${err.message}`);
                throw err;
            }
        }

        console.log(`\n[迁移] 执行完成: ${executedCount} 个新迁移, ${skippedCount} 个已跳过`);

    } finally {
        await conn.end();
    }
}

/**
 * 查看迁移状态
 */
async function showStatus() {
    const conn = await connectDb();

    try {
        await initMigrationLockTable(conn);
        await markExistingTablesAsMigrated(conn);
        const executed = await getExecutedMigrations(conn);
        const files = getMigrationFiles();

        console.log('\n=== 迁移状态 ===');
        console.log(`数据库: ${getDbConfig().database}`);
        console.log('');

        console.log('已执行:');
        for (const file of files) {
            if (executed.has(file)) {
                console.log(`  ✓ ${file}`);
            }
        }

        console.log('\n待执行:');
        const pendingFiles = files.filter(f => !executed.has(f));
        if (pendingFiles.length === 0) {
            console.log('  (无)');
        } else {
            for (const file of pendingFiles) {
                console.log(`  ○ ${file}`);
            }
        }

        console.log('');

    } finally {
        await conn.end();
    }
}

/**
 * 主函数
 */
async function main() {
    console.log('========================================');
    console.log('数据库迁移工具');
    console.log(`环境: ${isProd ? '生产 (dfx_ops_console)' : '调试 (dfx_ops_console_debug)'}`);
    if (isDry) console.log('模式: 预览 (不实际执行)');
    console.log('========================================\n');

    if (isStatus) {
        await showStatus();
    } else {
        await runMigrations();
    }
}

if (require.main === module) {
    main().catch(err => {
        console.error('\n[失败]', err.message);
        process.exit(1);
    });
}

// 导出给服务启动时自动调用
module.exports = { runMigrations };