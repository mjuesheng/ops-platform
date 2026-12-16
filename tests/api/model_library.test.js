'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

let dir;
let lib;

beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-lib-'));
    fs.writeFileSync(path.join(dir, '_generated.json'), JSON.stringify([
        {
            name: 'deploy',
            module: 'test_models.models.deploy',
            module_docstring: '部署模型：对现成环境做标准部署符合度核对。\n第二行',
            interfaces: [{
                name: 'query', params: ['model'], return_type: 'DeployResult',
                docstring: '查询部署符合度',
            }],
            typed_subclasses: [{
                name: 'SampleDeploy',
                products: ['hci'],
                category: 'cluster',
                docstring: 'BDR 环境规格核对',
                capability: '能力: 核对标准部署\n影响: 只读，不变环境\n回滚: 无',
                interfaces: {
                    query: {
                        Input: {
                            name: 'QueryInput', docstring: '查询入参',
                            fields: [{
                                name: 'cluster_id', type: 'str', description: '集群 ID',
                                required: true, default: null, example: 'c1',
                                unit: '', range: '',
                            }],
                        },
                        Output: {
                            name: 'QueryOutput', docstring: '',
                            fields: [{
                                name: 'ok', type: 'bool', description: '是否符合',
                                required: false, default: true, example: true,
                            }],
                        },
                    },
                },
            }],
        },
        {
            name: 'fault',
            typed_faults: [{
                name: 'CpuBurn',
                products: ['hci'],
                layer: 'L1_hardware',
                script: 'cpu_burn.sh',
                handler: 'test_models.models.fault.handlers.l1_hardware.CpuBurnHandlers',
                docstring: 'CPU 压力',
                capability: '能力: stress-ng 烧 CPU\n# TODO: 待审核',
                interfaces: {
                    execute: {
                        Input: {
                            name: 'ExecuteInput', fields: [{
                                name: 'duration', type: 'int', description: '持续时长',
                                required: true, default: 1, unit: 's', range: '1-60',
                            }],
                        },
                        Output: { name: 'ExecuteOutput', fields: [] },
                    },
                },
            }],
        },
        {
            _scenarios_meta: {
                scenes: [{ name: '巡检场景', category: '巡检', products: ['HCI'] }],
            },
        },
    ]));

    process.env.MODEL_LIBRARY_DIR = dir;
    jest.resetModules();
    lib = require('../../Service/dfx_platform/model_library');
});

afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.MODEL_LIBRARY_DIR;
});

test('目录统计：模型 / 类型 / 接口 / 分类', () => {
    const c = lib.buildCatalog();
    expect(c.summary).toEqual({
        models: 2, specs: 2, interfaces: 1, categories: 2, products: 1,
    });
    expect(c.models.map(m => m.title)).toEqual(['部署模型', '故障模型']);
    const deploy = c.models[0];
    expect(deploy.spec_count).toBe(1);
    expect(deploy.interface_count).toBe(1);
    expect(deploy.categories).toEqual(['cluster']);
    expect(deploy.description).toBe('部署模型：对现成环境做标准部署符合度核对。');
    expect(deploy.specs[0]).toMatchObject({
        id: 'deploy/SampleDeploy',
        name: 'SampleDeploy',
        category: 'cluster',
        group: 'cluster',
        products: ['hci'],
        interface_names: ['query'],
        summary: 'BDR 环境规格核对',
    });
    expect(deploy.specs[0].search_terms).toEqual(expect.arrayContaining([
        'SampleDeploy', 'cluster', 'hci', 'cluster_id', 'ok',
    ]));
});

test('fault 用 layer 作为分组，不再出现「未分类」', () => {
    const fault = lib.buildCatalog().models[1];
    expect(fault.title).toBe('故障模型');
    expect(fault.specs[0]).toMatchObject({
        name: 'CpuBurn', category: '', layer: 'L1_hardware', group: 'L1_hardware',
    });
    expect(fault.categories).toEqual(['L1_hardware']);
});

test('不使用 _scenarios_meta 作为使用场景', () => {
    const c = lib.buildCatalog();
    expect(c).not.toHaveProperty('scenarios');
    expect(JSON.stringify(c)).not.toContain('巡检场景');
    expect(c.usage_scenarios).toEqual({
        status: 'planned', note: '使用场景说明整理中，后续补充。',
    });
});

test('模型中文名与 README 一致', () => {
    expect(lib.MODEL_TITLES).toMatchObject({
        deploy: '部署模型',
        config: '配置模型',
        ops: '业务模型',
        business: '负载模型',
        fault: '故障模型',
        check: '检查模型',
        network: '组网模型',
    });
});

test('类型详情返回接口与 Input/Output 字段', () => {
    const spec = lib.getSpec('deploy/SampleDeploy');
    expect(spec).toMatchObject({
        id: 'deploy/SampleDeploy',
        model: 'deploy',
        model_title: '部署模型',
        name: 'SampleDeploy',
        capability: '能力: 核对标准部署\n影响: 只读，不变环境\n回滚: 无',
    });
    expect(spec.interfaces).toHaveLength(1);
    const query = spec.interfaces[0];
    expect(query.name).toBe('query');
    expect(query.input.fields[0]).toEqual({
        name: 'cluster_id', type: 'str', description: '集群 ID',
        unit: '', range: '', required: true, default: null, example: 'c1',
    });
    expect(query.output.fields[0]).toMatchObject({
        name: 'ok', type: 'bool', required: false, default: true, example: true,
    });
    expect(spec.model_interfaces[0]).toMatchObject({
        name: 'query', params: ['model'], return_type: 'DeployResult',
    });
});

test('fault 类型详情带 layer / script / handler', () => {
    const spec = lib.getSpec('fault/CpuBurn');
    expect(spec).toMatchObject({
        name: 'CpuBurn', layer: 'L1_hardware', group: 'L1_hardware',
        script: 'cpu_burn.sh',
        handler: 'test_models.models.fault.handlers.l1_hardware.CpuBurnHandlers',
    });
    expect(spec.interfaces[0].input.fields[0]).toMatchObject({
        name: 'duration', unit: 's', range: '1-60', default: 1,
    });
});

test('spec id 校验', () => {
    expect(() => lib.getSpec('')).toThrow(/缺少 spec id/);
    expect(() => lib.getSpec('nope/x')).toThrow(/模型不存在/);
    expect(() => lib.getSpec('fault/Nope')).toThrow(/spec 不存在/);
});
