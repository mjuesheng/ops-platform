-- 删除已退役的测试计划 / 个人月度计划 / 周计划旧表（2026-12-16）。
-- 说明：旧页面与后端模块（test_plan.js / personal_plan.js / weekly_plan.js）已删除；
--       旧迁移文件保留作为历史记录，本迁移只执行 DROP。
-- 清理前备份：/root/backups/dfx-plan-drop-old-tables-20261216_125241/old_tables.sql
-- 删除顺序：先删外键子表，再删父表。

DROP TABLE IF EXISTS test_plan_card;
DROP TABLE IF EXISTS test_plan_cell;
DROP TABLE IF EXISTS test_plan_row;
DROP TABLE IF EXISTS test_plan_year_config;
DROP TABLE IF EXISTS personal_plan_cell;
DROP TABLE IF EXISTS personal_plan_row;
DROP TABLE IF EXISTS weekly_plan_cell;
DROP TABLE IF EXISTS weekly_plan_issue;
DROP TABLE IF EXISTS weekly_plan_row;
