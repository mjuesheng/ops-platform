-- 产品分类调整：HCI 与 SCP 合并为 HCI&SCP（内部编码沿用 hci）。
-- 历史编码 scp / ske / ske_business / hci_sec 统一归一为 hci；托管云为新增产品，无存量数据。
UPDATE env_info SET platform_product_code = 'hci' WHERE platform_product_code IN ('scp','ske','ske_business','hci_sec');
UPDATE test_scene SET platform_product_code = 'hci' WHERE platform_product_code IN ('scp','ske','ske_business','hci_sec');
UPDATE inspection_result SET platform_product_code = 'hci' WHERE platform_product_code IN ('scp','ske','ske_business','hci_sec');
UPDATE testclaw_results_new SET platform_product_code = 'hci' WHERE platform_product_code IN ('scp','ske','ske_business','hci_sec');
UPDATE env_collect_log SET platform_product_code = 'hci' WHERE platform_product_code IN ('scp','ske','ske_business','hci_sec');
UPDATE mysql_proc_check_result SET platform_product_code = 'hci' WHERE platform_product_code IN ('scp','ske','ske_business','hci_sec');
UPDATE resource_leak_result SET platform_product_code = 'hci' WHERE platform_product_code IN ('scp','ske','ske_business','hci_sec');
UPDATE report_info SET product_code = 'hci' WHERE product_code IN ('scp','ske','ske_business','hci_sec');
UPDATE report_template SET product_code = 'hci' WHERE product_code IN ('scp','ske','ske_business','hci_sec');
UPDATE test_plan_grid SET product_code = 'hci' WHERE product_code IN ('scp','ske','ske_business','hci_sec');
UPDATE ops_ai_session_product SET product_code = 'hci' WHERE product_code IN ('scp','ske','ske_business','hci_sec');
UPDATE platform_monitor_alert_ack SET product_code = 'hci' WHERE product_code IN ('scp','ske','ske_business','hci_sec');
UPDATE platform_monitor_attempt SET product_code = 'hci' WHERE product_code IN ('scp','ske','ske_business','hci_sec');
UPDATE platform_monitor_binding SET product_code = 'hci' WHERE product_code IN ('scp','ske','ske_business','hci_sec');
UPDATE platform_upgrade_batch SET product_code = 'hci' WHERE product_code IN ('scp','ske','ske_business','hci_sec');
UPDATE platform_upgrade_download SET product_code = 'hci' WHERE product_code IN ('scp','ske','ske_business','hci_sec');
UPDATE platform_upgrade_package SET product_code = 'hci' WHERE product_code IN ('scp','ske','ske_business','hci_sec');
