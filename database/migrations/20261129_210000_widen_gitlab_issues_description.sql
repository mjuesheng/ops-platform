-- GitLab issue 描述可能超过 TEXT(64KB)，全量翻页同步时会报
-- "Data too long for column 'description'"，导致整批写入回滚。
ALTER TABLE `gitlab_issues`
  MODIFY COLUMN `description` mediumtext COMMENT 'Issue 描述（markdown）';
