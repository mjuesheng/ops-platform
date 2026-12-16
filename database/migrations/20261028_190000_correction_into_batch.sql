-- 纠正并入审核批次：不再「提纠正就立即下达」，改成跟审核一样攒进同一批下发。
--
-- 为什么改：
--   审核是两道闸——先裁决（落库），再人点「下发整批」，打包投出去；纠正是
--   一道闸——点「纠正这条」当场就把提示词投到会话里。两件事在人的心里是同一
--   件事（都是"我不服机器的话，让它重查"），入口却在两个地方、节奏也不同：
--   审完 15 条只投一次，纠正 3 条要投三次，每次都是一个新回合。
--
-- 并入的方式不是把纠正行搬进 ops_anomaly_review（那张表的语义是"AI 给了
-- 趋向等人裁决"，纠正的起点是"机器已定性、人不同意"，混表会让待审队列
-- 口径错乱），而是给纠正行加 batch_id，让批次可以同时容纳两类条目：
--   批次条目 = 审核行（挑处置路径干活） + 纠正行（补做现场诊断）
--   投递时合成一份提示词，回执侧本来就共用一套定位逻辑（见 review_batch.js
--   receiveCorrectionReceipt），不需要改。
--
-- 为什么 status 不加新值：
--   pending 本来就是「待下达」。以前它是"建完马上下达，几乎看不到"，现在
--   它变成主要停留态。加一个 pending_dispatch 只会让 reading 侧多一处判断，
--   语义没变。
--
-- 旧数据：已存在的纠正里 status='pending' 的（当天建单但投递失败的那几条）
-- batch_id 留 NULL，页面把它们当"待下发"显示，下次下发时一并带上，不需要回填。

ALTER TABLE `ops_anomaly_correction`
  ADD COLUMN `batch_id` BIGINT NULL
      COMMENT '所属下发批次；NULL = 还没下发。与审核行同义，让批次能混装两类条目'
      AFTER `codex_thread_id`,
  ADD KEY `idx_batch` (`batch_id`);

-- 纠正行也要能"在批次里被定位"：receiveReceipt 用 (result_id, anomaly_id)
-- 找 dispatched 的纠正，加了 batch_id 之后多一条按批次的路径。
ALTER TABLE `ops_anomaly_correction`
  ADD KEY `idx_result_status` (`result_id`, `status`);

-- 批次表加纠正计数：总条数 = 审核条目 + 纠正条目，页面的进度条要能说清
-- "这一批里 3 条审核 + 2 条纠正"。
ALTER TABLE `ops_review_batch`
  ADD COLUMN `review_count` INT NOT NULL DEFAULT 0
      COMMENT '本批审核条目数（下发时快照）' AFTER `total`,
  ADD COLUMN `correction_count` INT NOT NULL DEFAULT 0
      COMMENT '本批纠正条目数（下发时快照）' AFTER `review_count`;

-- 老批次回填：那时候只有审核条目，总数就是审核数
UPDATE `ops_review_batch` SET `review_count` = `total` WHERE `review_count` = 0;
