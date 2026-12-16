/**
 * 外部服务模块入口
 * 集中导出所有外部平台服务
 */

const gitlab = require('./gitlab');
const collect = require('./collect');
const hardwareDb = require('./hardware_db');
const opsDb = require('./platform_db');
const alert = require('./alert');
const scp = require('./scp');
const envHealth = require('./env_health');
const hciGc = require('./hci_gc');
const hci = require('./hci');
const td = require('./qianliu/td');

module.exports = {
  gitlab,
  collect,
  hardwareDb,
  opsDb,
  alert,
  scp,
  envHealth,
  hciGc,
  hci,
  td
};