import time
import requests
import json
import os
# 页面F12 获取cookie
# headers = {"Cookie": "<REDACTED>"}

headers = {
    "Authorization": "7sIwy8H4ZFEDoREuvPZnXxW018QtuVki"
}

# headers = {
#     "cookie": "<REDACTED>",
#     "authorization": "<REDACTED-JWT>"
# }
# CRH流水线版本ID：打开对应版本的流水线，然后查看URL上的feature值即可获取

hci_feature_id = '68bbceb7ebc0f9098c435e85' # 6.12.0
hci_version = '6.12.0'
# hci_feature_id = '68bf88d481f5334fed0fef4f' # 6.11.1R1
# hci_version = '6.11.1_R1'

# 流水线是否启用
enable_pipeline = True # 值为true 或 false则表示启禁用，为None则不操作



##################################################   过滤的流水线    ###########################################################################

filter_include_pipeline = None
filter_exclude_pipeline = None

success_pipeline = []
failed_pipeline = []

base = "" # 以哪个json文件作为编辑标准,如果都不选则全新生成

# 获取脚本所在目录的路径
script_dir = os.path.dirname(os.path.abspath(__file__))

env_info = json.load(open(os.path.join(script_dir, "env2pipeline.json"))) if base == "env2pipeline.json" else {}
pipeline_info = json.load(open(os.path.join(script_dir, "pipeline2env.json"))) if base == "pipeline2env.json" else {}

def cancel_edit(id):
    data = {
        "id": id,
        "save_type": "cancel" # 如果是取消则改成cancel
    }
    save_url = "https://example.internal/kong/ci_man/v1/tlx/pipeline/save"
    resp = requests.post(save_url, json=data, headers=headers, verify=False)
    time.sleep(2)

def save_edit(pipeline_config):
    data = {
        "id": pipeline_config["id"],
        "pipeline_config": pipeline_config, 
        "save_type": "save"
    }
    save_url = "https://example.internal/kong/ci_man/v1/tlx/pipeline/save"
    resp = requests.post(save_url, json=data, headers=headers, verify=False)
    print(resp.json()["message"])
    if "保存成功" in resp.json()["message"]:
        success_pipeline.append(pipeline_config['name'])
    # time.sleep(0.5)

def skip_pipeline(pipeline):
    # 跳过不匹配的流水线
    # if filter_include_pipeline and all(s.lower() not in pipeline['name'].lower() for s in filter_include_pipeline):
    #     return True
    if filter_exclude_pipeline and any(s.lower() in pipeline['name'].lower() for s in filter_exclude_pipeline):
        return True

    # 跳过没有权限的流水线
    if "sample-user" not in pipeline['tester']:
        return True
    # 跳过已修改的流水线
    # if pipeline['tester'] == "sample-user00000,员佳毅00000,罗旭79579,许昌胜00000,汪仕鑫00000,江锦弘56792,程祖钊63369" and (pipeline['path'] != "官方/21-稳定性" or pipeline['path'] != "官方/运维操作场景"):
    #     return True
    return False

def skip_pipeline_by_config(pipeline_config):
    # 跳过env_version不包含198.51.100.158的流水线
    # if "198.51.100.158" not in pipeline_config['build_info']['env_version'] or "DFX_mlx_low_latency_198.51.100.158" not in pipeline_config['build_info']['env_version'] :
    #     cancel_edit(pipeline_config["id"])
    #     return True
    return False
    

def get_edit_config(pipeline):
    # 获取详细的编辑信息
    edit_url = f"https://example.internal/kong/ci_man/v1/tlx/pipeline/{pipeline['id']}/config?edit=true"
    resp = requests.get(edit_url, headers=headers, verify=False)
    resp_json = resp.json()
    if "正在编辑" in resp_json.get("message"):
        print(resp_json.get("message"))
        failed_pipeline.append(pipeline['name'])
        raise ValueError(resp_json.get("message"))
    if resp_json.get("message") != '查询成功！':
        pass
    pipeline_config = resp_json.get("data", {})
    return pipeline_config

def edit_env_veriosn(pipeline_config):
    name = pipeline_config["name"]
    if base == "pipeline2env.json": # 修改当前流水线的配置信息
        if pipeline_info.get(name):
            pipeline_config["name"] = pipeline_info[name]["name"]
            pipeline_config["desc"] = pipeline_info[name]["description"]
            pipeline_config["build_info"].update({
                "catalog": pipeline_info[name]["catalog"],
                "env_version": pipeline_info[name]["env_version"],
                "tlx": "mark_tl__tl5",
                "all_case_tag": "all_case_tag",
                "case_level": "all",
                "module": "all",
                "ecloud_branch": "develop/6.12.0",
                "epoch_branch": "main",
                "ignore": "",
                "concurrency": len(pipeline_info[name]["env_version"].split())
            })
            # 在流水线运行环境上补充该环境运行的流水线名称
            for env in pipeline_info[name]["env_version"].split():
                if not env_info.get(env):
                    env_info[env] = []
                    env_info[env].append(name)
                elif name not in env_info[env]:
                    env_info[env].append(name)
        else: # 如果是新增的流水线
            pipeline_info[name] = {
                "name": name,
                "env_version": pipeline_config["build_info"]["env_version"],
                "catalog": pipeline_config["build_info"]["catalog"],
                "description": pipeline_config["desc"],
                "ecloud_branch": pipeline_config["build_info"]["ecloud_branch"]
            }
    elif base == "env2pipeline.json": # 基于环境信息修改每个流水线有的环境配置
        env_version = []
        for env,pipeline_list in env_info.items():
            # 查看当前流水线有哪些环境要运行
            if name in pipeline_list:
                env_version.append(env)
        pipeline_config["build_info"]["env_version"] = " ".join(env_version) # 更新当前流水线要跑的环境
        if pipeline_info.get(name) is None: # 如果没有这个流水线信息则补充
            pipeline_info[name] = {
                "name": name,
                "env_version": env_version,
                "catalog": pipeline_config["build_info"]["catalog"],
                "description": pipeline_config["desc"],
                "ecloud_branch": pipeline_config["build_info"]["ecloud_branch"]
            }
        else:
            pipeline_info[name].update({
                "name": name,
                "env_version": env_version,
                "catalog": pipeline_config["build_info"]["catalog"],
                "description": pipeline_config["desc"],
                "ecloud_branch": pipeline_config["build_info"]["ecloud_branch"]
            })
    else:
        # 全新生成
        for env in pipeline_config["build_info"]["env_version"].split():
            if not env_info.get(env):
                env_info[env] = []
                env_info[env].append(name)
            elif name not in env_info[env]:
                env_info[env].append(name)
        # 全新生成流水线
        pipeline_info[name] = {
            "name": name,
            "env_version": pipeline_config["build_info"]["env_version"],
            "catalog": pipeline_config["build_info"]["catalog"],
            "description": pipeline_config["desc"],
            "ecloud_branch": pipeline_config["build_info"]["ecloud_branch"]
        }

def edit_enable(pipeline_config):
    # 处理是否启用禁用
    pass
    # if enable_pipeline is not None and pipeline_config['is_active'] != enable_pipeline:
    #     assert isinstance(enable_pipeline, bool)

    #     active_url = "https://example.internal/kong/ci_man/v1/api/cicd/pipelines/active"
    #     data = {
    #         "pipeline_id": pipeline_config["pipeline_id"],
    #     }
    #     resp = requests.post(active_url, json=data, headers=headers, verify=False)
    #     print(resp.json()["message"])

def edit_path(pipeline_config):
    if pipeline_config['path'] == "官方/21-稳定性" or pipeline_config['path'] == "官方/运维操作场景":
        pipeline_config['path'] = "官方/21-稳定性/运维操作场景"

def edit_tester(pipeline_config):
    pipeline_config['tester'] = "sample-user00000,员佳毅00000,罗旭79579,许昌胜00000,汪仕鑫00000,江锦弘56792,程祖钊63369"

def edit_desc(pipeline_config):
    pass
    # if pipeline_info.get(pipeline_config['name']):
        # pipeline_config['desc'] = f"模块责任人为:{pipeline_info[pipeline_config['name']]['owner']}"

def edit_branch(pipeline_config):
    if pipeline_config['build_info']['ecloud_branch'] == "63369/6.12.0/scp_stability":
       pipeline_config['build_info']['ecloud_branch'] = "develop/6.12.0"

def edit_config(pipeline_config):
    # edit_enable(pipeline_config)
    edit_env_veriosn(pipeline_config)
    edit_path(pipeline_config)
    edit_tester(pipeline_config)
    save_edit(pipeline_config)

def get_pipeline():
    # 批量编辑HCI6120稳定性流水线
    list_pipeline_url = f"https://example.internal/kong/ci_man/v1/tlx/pipelines/list?page=1&limit=100&tlx=&feature={hci_feature_id}&tester=&type=official&name=&sort_by=name&order=desc&refresh=true&product=HCI&version={hci_version}"

    resp = requests.get(list_pipeline_url, verify=False)
    pipelines = resp.json().get("data", {}).get("data", [])

    return pipelines

def main():
    pipelines = get_pipeline()

    for pipeline in pipelines:
        if skip_pipeline(pipeline):
            continue

        try:
            pipeline_config = get_edit_config(pipeline)
        except BaseException:
            continue

        # 根据流水线配置跳过流水线
        if skip_pipeline_by_config(pipeline_config):
            continue
        
        edit_config(pipeline_config) # 修改流水线
        # cancel_edit(pipeline['id']) # 取消修改流水线
        
    print("执行成功的流水线是:\n")
    print("\n".join(success_pipeline))
    print("执行成功的流水线是:\n")
    print("\n".join(failed_pipeline))
    print("需要输出的内容是：")
    import json
    print(json.dumps(pipeline_info, indent=4, ensure_ascii=False))
    print(json.dumps(env_info, indent=4, ensure_ascii=False))
    import os
    # 向当前目录下的env2pipeline.json写入env_info
    with open(os.path.join(script_dir, "env2pipeline.json"), "w", encoding="utf-8") as f:
        json.dump(env_info, f, ensure_ascii=False, indent=4)
    # 向当前目录下的pipeline2env.json写入pipeline_info
    with open(os.path.join(script_dir, "pipeline2env.json"), "w", encoding="utf-8") as f:
        json.dump(pipeline_info, f, ensure_ascii=False, indent=4)

main()