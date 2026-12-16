'use strict';

const request = require('supertest');
const express = require('express');

jest.mock('../../Service/export_service', () => ({
  opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
  hardwareDb: { pool: null },
}));

// 可切换的产品知识配置 + 角色配置
const rolesState = { reviewer: [], productIds: [] };
const pkState = {
  product_ids: ['hci', 'scp', 'ske'],
  operations: ['import', 'update', 'withdraw', 'restore'],
  source_roles: ['official_whitepaper', 'product_doc', 'release_note'],
  allowed_download_hosts: [],
  builder_version: 'b1', builder_artifact_hash: 'BH',
  renderer_version: 'r1', renderer_artifact_hash: 'RH',
  publish_targets: [], source_check_scope: 'full',
  approval_identity_assurance: 'idtrust_verified',
};

jest.mock('../../config', () => ({
  getApiPort: () => 8099,
  setDebugMode: jest.fn(),
  getDatabaseConfig: () => ({ host: 'localhost', port: 3306, user: 'root', password: '', database: 'test' }),
  loadProductKnowledgeConfig: () => pkState,
  loadRolesConfig: () => ({
    roles: { product_knowledge_reviewer: rolesState.reviewer },
    allowed_product_ids: rolesState.productIds,
    allowed_targets: [],
  }),
}));

jest.mock('../../Service/api_server/modules/auth', () => ({
  getCurrentUser: jest.fn(() => ({ name: 'reviewer-1', username: 'reviewer-1' })),
}));

const productKb = require('../../Service/dfx_platform/product_knowledge');

/** 行为可控的 mock pool（按 SQL 片段返回）。 */
function makePool() {
  const state = { draft: null, action: null, dupAction: null, dupDraft: null,
                  targetResult: null };
  const conn = {
    query: jest.fn(async (sql, params) => {
      const s = sql.replace(/\s+/g, ' ').trim();
      // product_knowledge_draft 读（FOR UPDATE / 普通）
      if (/SELECT \* FROM product_knowledge_draft WHERE id = \? FOR UPDATE/.test(s)) {
        return [[state.draft ? { ...state.draft } : null].filter(Boolean), []];
      }
      if (/SELECT \* FROM product_knowledge_draft WHERE id = \?/.test(s)) {
        return [[state.draft ? { ...state.draft } : null].filter(Boolean), []];
      }
      // K01 幂等：同 product+scope+batch
      if (/FROM product_knowledge_draft WHERE product_id = \? AND source_scope <=> \? AND source_batch_hash = \?/.test(s)) {
        return [state.dupDraft ? [state.dupDraft] : [], []];
      }
      // K01 撞键回读
      if (/FROM product_knowledge_draft WHERE product_id = \? AND source_batch_hash = \?/.test(s)) {
        return [state.dupDraft ? [state.dupDraft] : [], []];
      }
      if (/INSERT INTO product_knowledge_draft/.test(s)) { state.draft = state.draft || { id: params[0] }; return [{ insertId: 1 }]; }
      if (/UPDATE product_knowledge_draft SET/.test(s)) return [{ affectedRows: 1 }];
      // 动作：business_key 幂等查询
      if (/SELECT id, status(, result_json)? FROM ops_ai_action WHERE business_key = \? LIMIT 1/.test(s)) {
        return [state.dupAction ? [state.dupAction] : [], []];
      }
      if (/INSERT INTO ops_ai_action/.test(s)) return [{ insertId: 1 }];
      if (/SELECT \* FROM ops_ai_action WHERE id = \? FOR UPDATE/.test(s)) {
        return [[state.action ? { ...state.action } : null].filter(Boolean), []];
      }
      if (/FROM ops_ai_action WHERE id = \?/.test(s)) {
        return [[state.action ? { ...state.action } : null].filter(Boolean), []];
      }
      if (/UPDATE ops_ai_action SET/.test(s)) return [{ affectedRows: 1 }];
      // 发布目标结果
      if (/FROM product_publish_target_result/.test(s)) {
        return [state.targetResult ? [state.targetResult] : [], []];
      }
      if (/INSERT INTO product_publish_target_result/.test(s)) return [{ insertId: 1 }];
      if (/UPDATE product_publish_target_result SET/.test(s)) return [{ affectedRows: 1 }];
      // K04
      if (/FROM product_knowledge_draft WHERE product_id = \? AND status = 'published'/.test(s)) {
        return [state.published ? [state.published] : [], []];
      }
      if (/FROM product_knowledge_draft WHERE product_id = \? AND status IN/.test(s)) {
        return [state.inflight || [], []];
      }
      if (/INSERT INTO ops_action_receipt/.test(s)) return [{ insertId: 1 }];
      return [[], []];
    }),
    beginTransaction: jest.fn().mockResolvedValue(),
    commit: jest.fn().mockResolvedValue(),
    rollback: jest.fn().mockResolvedValue(),
    release: jest.fn(),
  };
  return {
    _state: state,
    getConnection: jest.fn().mockResolvedValue(conn),
    query: conn.query,
    _conn: conn,
  };
}

const REFS = [{ source_id: 'src-1', source_file_hash: 'abc', source_role: 'official_whitepaper',
                product_id: 'hci', revision: 'v1' }];

describe('product_knowledge 模块（P11）', () => {
  let app, pool;

  beforeAll(() => {
    app = express();
    app.use(express.json());
    pool = makePool();
    productKb.init(pool, { info: jest.fn(), error: jest.fn() });
    app.use(productKb.router);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    Object.assign(pool._state, { draft: null, action: null, dupAction: null,
                                 dupDraft: null, targetResult: null,
                                 published: null, inflight: [] });
    rolesState.reviewer = [];
    rolesState.productIds = [];
    pkState.publish_targets = [];
  });

  describe('K01 建草案', () => {
    test('缺 product_id → 400 MISSING_PRODUCT_ID', async () => {
      const res = await request(app).post('/api/testclaw/product-knowledge/drafts')
        .send({ operation: 'import', version: 'v1', source_refs: REFS });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('MISSING_PRODUCT_ID');
    });

    test('非法 product_id → 400 INVALID_PRODUCT_ID', async () => {
      const res = await request(app).post('/api/testclaw/product-knowledge/drafts')
        .send({ product_id: 'nope', operation: 'import', version: 'v1', source_refs: REFS });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('INVALID_PRODUCT_ID');
    });

    test('非法 operation → 400 INVALID_OPERATION', async () => {
      const res = await request(app).post('/api/testclaw/product-knowledge/drafts')
        .send({ product_id: 'hci', operation: 'nuke', version: 'v1', source_refs: REFS });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('INVALID_OPERATION');
    });

    test('缺 source_refs → 400 MISSING_SOURCE_REFS', async () => {
      const res = await request(app).post('/api/testclaw/product-knowledge/drafts')
        .send({ product_id: 'hci', operation: 'import', version: 'v1' });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('MISSING_SOURCE_REFS');
    });

    test('model 下载 URL 未命中白名单 → 400 MODEL_URL_NOT_ALLOWED', async () => {
      const res = await request(app).post('/api/testclaw/product-knowledge/drafts')
        .send({ product_id: 'hci', operation: 'import', version: 'v1', source_refs: REFS,
                intent: { download_url: 'http://evil.example/x.pdf' } });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('MODEL_URL_NOT_ALLOWED');
    });

    test('合法 → 202 建草案 + prepare 动作', async () => {
      const res = await request(app).post('/api/testclaw/product-knowledge/drafts')
        .send({ product_id: 'hci', operation: 'import', version: 'v1', source_refs: REFS });
      expect(res.status).toBe(202);
      expect(res.body.status).toBe('draft_prepare');
      expect(res.body.draft_id).toBeTruthy();
      expect(res.body.action_id).toBeTruthy();
    });

    test('同批次已存在 → 202 幂等', async () => {
      pool._state.dupDraft = { id: 'd-exist', status: 'draft', prepare_action_id: 'a-exist' };
      const res = await request(app).post('/api/testclaw/product-knowledge/drafts')
        .send({ product_id: 'hci', operation: 'import', version: 'v1', source_refs: REFS });
      expect(res.status).toBe(202);
      expect(res.body.idempotent).toBe(true);
      expect(res.body.draft_id).toBe('d-exist');
    });
  });

  describe('K02 查询 / 编辑', () => {
    test('不存在 → 404 DRAFT_NOT_FOUND', async () => {
      const res = await request(app).get('/api/testclaw/product-knowledge/drafts/none');
      expect(res.status).toBe(404);
      expect(res.body.error).toBe('DRAFT_NOT_FOUND');
    });

    test('查询返回 allowed_actions', async () => {
      pool._state.draft = { id: 'd1', product_id: 'hci', status: 'draft', draft_version: 1,
                            render_status: 'ready', rendered_version: 1 };
      const res = await request(app).get('/api/testclaw/product-knowledge/drafts/d1');
      expect(res.status).toBe(200);
      expect(res.body.draft.allowed_actions).toEqual(expect.arrayContaining(['edit', 'review']));
    });

    test('版本冲突 → 409 DRAFT_VERSION_CONFLICT', async () => {
      pool._state.draft = { id: 'd1', status: 'draft', draft_version: 3 };
      const res = await request(app).patch('/api/testclaw/product-knowledge/drafts/d1')
        .send({ content: { a: 1 }, expected_draft_version: 2 });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('DRAFT_VERSION_CONFLICT');
    });

    test('不可编辑状态 → 409 DRAFT_NOT_EDITABLE', async () => {
      pool._state.draft = { id: 'd1', status: 'approved', draft_version: 1 };
      const res = await request(app).patch('/api/testclaw/product-knowledge/drafts/d1')
        .send({ content: { a: 1 } });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('DRAFT_NOT_EDITABLE');
    });

    test('合法编辑 → draft_version+1，旧批准失效', async () => {
      pool._state.draft = { id: 'd1', status: 'draft', draft_version: 1 };
      const res = await request(app).patch('/api/testclaw/product-knowledge/drafts/d1')
        .send({ content: { cards: [] } });
      expect(res.status).toBe(200);
      expect(res.body.draft_version).toBe(2);
      expect(res.body.render_status).toBe('pending');
    });
  });

  describe('K03 审核门禁', () => {
    test('生产登录未就绪 → 403 REVIEW_AUTH_NOT_READY', async () => {
      delete process.env.OPS_REVIEW_AUTH_READY;
      const res = await request(app)
        .post('/api/testclaw/product-knowledge/drafts/d1/review')
        .send({ decision: 'approve' });
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('REVIEW_AUTH_NOT_READY');
    });

    test('登录就绪但非产品审核人 → 403 REVIEWER_NOT_AUTHORIZED', async () => {
      process.env.OPS_REVIEW_AUTH_READY = '1';
      rolesState.reviewer = [];
      const res = await request(app)
        .post('/api/testclaw/product-knowledge/drafts/d1/review')
        .send({ decision: 'approve' });
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('REVIEWER_NOT_AUTHORIZED');
      delete process.env.OPS_REVIEW_AUTH_READY;
    });

    test('产品范围越权 → 403 PRODUCT_SCOPE_FORBIDDEN', async () => {
      process.env.OPS_REVIEW_AUTH_READY = '1';
      rolesState.reviewer = ['reviewer-1'];
      rolesState.productIds = ['scp']; // 草稿是 hci
      pool._state.draft = { id: 'd1', product_id: 'hci', status: 'draft',
                            draft_version: 1, render_status: 'ready', rendered_version: 1,
                            builder_artifact_hash: 'BH' };
      const res = await request(app)
        .post('/api/testclaw/product-knowledge/drafts/d1/review')
        .send({ decision: 'approve' });
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('PRODUCT_SCOPE_FORBIDDEN');
      delete process.env.OPS_REVIEW_AUTH_READY;
    });

    test('渲染未就绪 → 409 RENDER_NOT_READY', async () => {
      process.env.OPS_REVIEW_AUTH_READY = '1';
      rolesState.reviewer = ['reviewer-1'];
      pool._state.draft = { id: 'd1', product_id: 'hci', status: 'draft',
                            draft_version: 2, render_status: 'ready', rendered_version: 1,
                            builder_artifact_hash: 'BH' };
      const res = await request(app)
        .post('/api/testclaw/product-knowledge/drafts/d1/review')
        .send({ decision: 'approve' });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('RENDER_NOT_READY');
      delete process.env.OPS_REVIEW_AUTH_READY;
    });

    test('builder 身份不匹配 → 409 BUILDER_IDENTITY_MISMATCH', async () => {
      process.env.OPS_REVIEW_AUTH_READY = '1';
      rolesState.reviewer = ['reviewer-1'];
      pool._state.draft = { id: 'd1', product_id: 'hci', status: 'draft', draft_version: 1,
                            render_status: 'ready', rendered_version: 1,
                            builder_artifact_hash: 'STALE' };
      const res = await request(app)
        .post('/api/testclaw/product-knowledge/drafts/d1/review')
        .send({ decision: 'approve' });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('BUILDER_IDENTITY_MISMATCH');
      delete process.env.OPS_REVIEW_AUTH_READY;
    });

    test('合法批准 → approved + 冻结 bundle + publish 子动作', async () => {
      process.env.OPS_REVIEW_AUTH_READY = '1';
      rolesState.reviewer = ['reviewer-1'];
      pool._state.draft = { id: 'd1', product_id: 'hci', status: 'draft', draft_version: 1,
                            render_status: 'ready', rendered_version: 1,
                            builder_version: 'b1', builder_artifact_hash: 'BH',
                            renderer_version: 'r1', renderer_artifact_hash: 'RH',
                            canonical_hash: 'CH', file_list_hash: 'FH' };
      const res = await request(app)
        .post('/api/testclaw/product-knowledge/drafts/d1/review')
        .send({ decision: 'approve' });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('approved');
      expect(res.body.approved_bundle_hash).toBeTruthy();
      expect(res.body.publish_action_id).toBeTruthy();
      delete process.env.OPS_REVIEW_AUTH_READY;
    });

    test('驳回 → rejected', async () => {
      process.env.OPS_REVIEW_AUTH_READY = '1';
      rolesState.reviewer = ['reviewer-1'];
      pool._state.draft = { id: 'd1', product_id: 'hci', status: 'draft', draft_version: 1,
                            render_status: 'ready', rendered_version: 1,
                            builder_artifact_hash: 'BH' };
      const res = await request(app)
        .post('/api/testclaw/product-knowledge/drafts/d1/review')
        .send({ decision: 'reject', note: '来源不足' });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('rejected');
      delete process.env.OPS_REVIEW_AUTH_READY;
    });
  });

  describe('K05 只读来源检查', () => {
    test('缺 request_id → 400 MISSING_REQUEST_ID', async () => {
      const res = await request(app)
        .post('/api/testclaw/product-knowledge/hci/source-checks')
        .send({ source_refs: REFS });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('MISSING_REQUEST_ID');
    });

    test('同批次已登记 → 200 no_change，不建空草案', async () => {
      pool._state.dupDraft = { id: 'd-exist', status: 'draft' };
      const res = await request(app)
        .post('/api/testclaw/product-knowledge/hci/source-checks')
        .send({ request_id: 'req-1', source_refs: REFS });
      expect(res.status).toBe(200);
      expect(res.body.result).toBe('no_change');
    });

    test('同 request_id 幂等 → 返回既有动作', async () => {
      pool._state.dupAction = { id: 'a-1', status: 'succeeded' };
      const res = await request(app)
        .post('/api/testclaw/product-knowledge/hci/source-checks')
        .send({ request_id: 'req-1', source_refs: REFS });
      expect(res.status).toBe(200);
      expect(res.body.idempotent).toBe(true);
      expect(res.body.action_id).toBe('a-1');
    });

    test('有新变化 → 202 建 source_check 动作', async () => {
      const res = await request(app)
        .post('/api/testclaw/product-knowledge/hci/source-checks')
        .send({ request_id: 'req-2', source_refs: REFS });
      expect(res.status).toBe(202);
      expect(res.body.result).toBe('check_requested');
      expect(res.body.action_id).toBeTruthy();
    });
  });

  describe('产品 / 经验动作隔离（铁律）', () => {
    test('PRODUCT_ACTION_TYPES 不含经验类型', () => {
      expect(productKb.PRODUCT_ACTION_TYPES.has('generate_experience')).toBe(false);
      expect(productKb.PRODUCT_ACTION_TYPES.has('render_experience')).toBe(false);
      expect(productKb.PRODUCT_ACTION_TYPES.has('publish_experience')).toBe(false);
      expect(productKb.PRODUCT_ACTION_TYPES.has('prepare_product_knowledge')).toBe(true);
    });

    test('loadClaimAddendum 对经验动作返回 null', async () => {
      const add = await productKb.loadClaimAddendum({ action_type: 'render_experience', draft_id: 7 });
      expect(add).toBeNull();
    });
  });
});
