#!/usr/bin/env python3
"""
TD 缺陷查询工具
通过 ep_jwt_token 访问 TD 平台 REST API，查询缺陷列表、详情、评论等。
"""

import os
import sys
import json
import time
import argparse
import base64
import requests
from typing import Optional


SESSION_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "config", "td_session.json")


class TDClient:
    """TD 缺陷平台 API 客户端，支持两种认证方式：
    1. JWT Cookie：通过浏览器 ep_jwt_token 直接访问 example.internal
    2. API Token：通过千流网关 example.internal/td 代理访问
    """

    GATEWAY_BASE = "https://example.internal/td"
    DIRECT_BASE = "https://example.internal"

    def __init__(self):
        self.base_url = self.DIRECT_BASE
        self.auth_mode = "JWT"
        self.api_token: Optional[str] = None
        self.product_id: Optional[int] = None
        self.session: Optional[requests.Session] = None
        self.default_filters: dict = {}
        self._load_session()

    # ==================== Session 持久化 ====================

    def _load_session(self) -> None:
        """从 config/td_session.json 恢复 session 和默认筛选"""
        if not os.path.exists(SESSION_FILE):
            return
        try:
            with open(SESSION_FILE, "r") as f:
                state = json.load(f)
            session = requests.Session()
            session.headers.update({
                "Accept": "application/json, text/plain, */*",
                "Content-Type": "application/json;charset=UTF-8",
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            })
            auth_mode = state.get("auth_mode", "JWT")
            self.auth_mode = auth_mode
            if auth_mode == "API Token" and state.get("api_token"):
                self.base_url = self.GATEWAY_BASE
                self.api_token = state["api_token"]
                session.headers["token"] = self.api_token
            else:
                self.base_url = self.DIRECT_BASE
                session.headers.update({
                    "Origin": self.DIRECT_BASE,
                    "Referer": f"{self.DIRECT_BASE}/",
                })
                cookie_obj = state.get("cookie", {})
                if isinstance(cookie_obj, dict):
                    key = cookie_obj.get("key", "ep_jwt_token")
                    value = cookie_obj.get("value", "")
                else:
                    key, value = cookie_obj.split("=", 1) if "=" in cookie_obj else ("ep_jwt_token", cookie_obj)
                if not value:
                    return
                session.cookies.set(key, value)
            if state.get("product_id"):
                session.headers["PRODUCT-ID"] = str(state["product_id"])
            self.session = session
            self.product_id = state.get("product_id")
            self.default_filters = state.get("default_filters", {})
        except Exception:
            pass

    def _save_session(self) -> bool:
        """保存 session 和默认筛选到 config/td_session.json"""
        if not self.session:
            return False
        data = {
            "auth_mode": self.auth_mode,
            "product_id": self.product_id,
            "default_filters": self.default_filters,
        }
        if self.auth_mode == "API Token" and self.api_token:
            data["api_token"] = self.api_token
        else:
            cookies = list(self.session.cookies.items())
            data["cookie"] = {"key": cookies[0][0], "value": cookies[0][1]} if cookies else {}
        with open(SESSION_FILE, "w") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)
        return True

    # ==================== 认证 ====================

    def connect(self, token: str, product_id: int = None) -> str:
        """认证连接 TD

        Args:
            token: JWT Token（以 eyJ 开头）、API Token（UUID 格式，走千流网关）或完整 Cookie 字符串
            product_id: 产品 ID（可选）

        Returns:
            str: 连接结果
        """
        session = requests.Session()
        session.headers.update({
            "Accept": "application/json, text/plain, */*",
            "Content-Type": "application/json;charset=UTF-8",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        })

        stripped = token.strip()
        if stripped.startswith("eyJ") and "." in stripped and len(stripped) > 50:
            # 纯 JWT，包装为 ep_jwt_token
            self.auth_mode = "JWT"
            self.base_url = self.DIRECT_BASE
            self.api_token = None
            session.headers.update({
                "Origin": self.DIRECT_BASE,
                "Referer": f"{self.DIRECT_BASE}/",
            })
            session.cookies.set("ep_jwt_token", stripped)
        elif "-" in stripped and len(stripped) == 36 and stripped.count("-") == 4:
            # API Token（UUID 格式），走千流网关
            self.auth_mode = "API Token"
            self.base_url = self.GATEWAY_BASE
            self.api_token = stripped
            session.headers["token"] = stripped
        else:
            # 完整 Cookie 字符串
            self.auth_mode = "JWT"
            self.base_url = self.DIRECT_BASE
            self.api_token = None
            session.headers.update({
                "Origin": self.DIRECT_BASE,
                "Referer": f"{self.DIRECT_BASE}/",
            })
            for item in stripped.split(";"):
                item = item.strip()
                if "=" in item:
                    k, v = item.split("=", 1)
                    session.cookies.set(k.strip(), v.strip())

        self.session = session
        if product_id is not None:
            self.product_id = int(product_id)
            session.headers["PRODUCT-ID"] = str(self.product_id)
        self._save_session()

        # 解析 JWT payload 显示登录用户（仅 JWT 模式）
        user_info = ""
        if self.auth_mode == "JWT":
            try:
                payload_b64 = stripped.split(".")[1] + "="
                payload = json.loads(base64.urlsafe_b64decode(payload_b64))
                user_info = f"，用户: {payload.get('display_name', payload.get('username', ''))}"
            except Exception:
                pass

        msg = f"成功连接 TD（{self.auth_mode}）：{self.base_url}{user_info}"
        if self.product_id is not None:
            msg += f"，产品 ID：{self.product_id}"
        else:
            msg += "（未设置产品 ID，请通过 set-product 设置）"
        return msg

    def disconnect(self) -> str:
        """断开连接，清除本地 session"""
        if os.path.exists(SESSION_FILE):
            os.remove(SESSION_FILE)
        self.session = None
        self.product_id = None
        return "已断开 TD 连接"

    def set_product(self, product_id: int) -> str:
        """设置当前产品 ID"""
        if not self.session:
            return "错误：未连接 TD，请先调用 connect"
        self.product_id = int(product_id)
        self.session.headers["PRODUCT-ID"] = str(self.product_id)
        self._save_session()
        return f"已切换到产品 ID：{self.product_id}"

    # ==================== 查询 ====================

    def list_products(self, keyword: str = "") -> str:
        """查询产品列表（可选按关键词过滤）

        GET /api/v1/product
        """
        err = self._check()
        if err:
            return err
        try:
            params = {"keyword": keyword} if keyword else {}
            resp = self.session.get(self._url("product"), params=params, timeout=30)
            resp.raise_for_status()
            result = resp.json()
            if not result.get("success"):
                return json.dumps({"success": False, "error": result}, ensure_ascii=False, indent=2)
            data = result.get("data", [])
            items = data if isinstance(data, list) else data.get("rows", [])
            if keyword:
                items = [p for p in items if keyword.lower() in p.get("name", "").lower()]
            out = [{"id": p["id"], "name": p.get("name", "")} for p in items]
            return json.dumps({"success": True, "data": out, "total": len(out)}, ensure_ascii=False, indent=2)
        except requests.exceptions.RequestException as e:
            return json.dumps({"success": False, "error": str(e)}, ensure_ascii=False, indent=2)

    def get_by_id(self, td_key: str) -> str:
        """通过 TD 号查询详情

        GET /api/v1/defect/by_key/{td_key}

        支持纯数字 ID 或 CP-xxx 格式。
        返回字段：id, key, summary, severity, status, assigner, version, ipd_project, create_time, desc
        """
        err = self._check()
        if err:
            return err
        try:
            resp = self.session.get(self._url(f"defect/by_key/{td_key}"), timeout=30)
            resp.raise_for_status()
            result = resp.json()
            if not result.get("success"):
                return json.dumps({"success": False, "error": result}, ensure_ascii=False, indent=2)
            data = result["data"]
            f = data.get("fields", {})
            formatted = {
                "id": data.get("id"),
                "key": str(f.get("key", td_key)),
                "summary": f.get("summary", ""),
                "severity": (f.get("severity") or {}).get("key", ""),
                "status": f.get("workflow_name", ""),
                "assigner": (f.get("assigner") or {}).get("display_name", ""),
                "version": f.get("version_name", ""),
                "ipd_project": f.get("ipd_project_name", ""),
                "create_time": (f.get("create_at") or data.get("create_time") or "")[:10],
                "desc": f.get("desc", ""),
            }
            return json.dumps({"success": True, "data": formatted}, ensure_ascii=False, indent=2)
        except requests.exceptions.RequestException as e:
            return json.dumps({"success": False, "error": str(e)}, ensure_ascii=False, indent=2)

    def search(
        self,
        keyword: str = "",
        version: str = "",
        severity: str = "",
        status: str = "",
        assignee: str = "",
        creator: str = "",
        page_no: int = 1,
        page_size: int = 50,
        start_date: str = "",
    ) -> str:
        """多字段条件搜索缺陷（支持时间过滤）

        POST /api/v1/defect/es/es_search_by_fields

        筛选逻辑：
          - keyword：模糊匹配标题（summary），未指定时使用配置文件默认值
          - version：精确匹配版本名，未指定时使用配置文件默认值
          - creator：精确匹配创建人姓名，支持多值（OR），多值写在配置文件 default_filters.creators
          - severity：精确匹配 severity1-4
          - status：精确匹配状态名
          - assignee：模糊匹配指派人姓名
          - start_date：格式 YYYY-MM-DD，返回 create_time >= start_date 的记录

        返回字段：key, summary, severity, status, assigner, creator, responsible_person, version, create_time
        """
        err = self._check()
        if err:
            return err

        # CLI 未指定时使用配置文件的默认筛选
        kw = keyword or self.default_filters.get("keyword", "")
        ver = version or self.default_filters.get("version", "")
        creators = self.default_filters.get("creators", [])

        query = {
            "product_id": self.product_id,
            "page_no": page_no,
            "page_size": page_size,
            "query_conditions": {"and": {"fields": {}}, "or": {"fields": {}}, "not": {"fields": {}}},
        }
        if kw:
            query["query_conditions"]["or"]["fields"]["summary"] = f"*{kw}*"
        if ver:
            query["query_conditions"]["and"]["fields"]["td_v2_version"] = ver
        if severity:
            query["query_conditions"]["and"]["fields"]["severity"] = severity
        if status:
            query["query_conditions"]["and"]["fields"]["workflow_name"] = status
        if assignee:
            query["query_conditions"]["or"]["fields"]["assigner.display_name"] = f"*{assignee}*"

        try:
            max_retries = 3
            for attempt in range(max_retries):
                try:
                    resp = self.session.post(
                        self._url(f"defect/es/es_search_by_fields?_t={int(time.time() * 1000)}"),
                        json=query,
                        timeout=60,
                    )
                    resp.raise_for_status()
                    break
                except (requests.exceptions.ChunkedEncodingError, requests.exceptions.ConnectionError) as e:
                    if attempt < max_retries - 1:
                        print(f"[WARN] 搜索请求失败（第{attempt+1}次），2s 后重试: {e}", file=sys.stderr)
                        time.sleep(2)
                    else:
                        raise
            result = resp.json()
            if not result.get("success"):
                return json.dumps({"success": False, "error": result}, ensure_ascii=False, indent=2)
            rows = result.get("data", {}).get("rows", [])
            total = result.get("data", {}).get("total", len(rows))

            # 后处理过滤
            def _row_time(r):
                return (r.get("fields", {}).get("create_at") or "")[:10]
            if start_date:
                rows = [r for r in rows if _row_time(r) >= start_date]
            # 创建人过滤（客户端过滤，支持多值 OR）
            _all_creators = [creator] + self.default_filters.get("creators", []) if creator else self.default_filters.get("creators", [])
            if _all_creators:
                rows = [r for r in rows if (r.get("fields", {}).get("creator") or {}).get("display_name", "") in _all_creators]
            total = len(rows)

            items = [{
                "key": str(r.get("fields", {}).get("key", "")),
                "summary": r.get("fields", {}).get("summary", ""),
                "severity": (r.get("fields", {}).get("severity") or {}).get("key", ""),
                "status": r.get("fields", {}).get("workflow_name", ""),
                "assigner": (r.get("fields", {}).get("assigner") or {}).get("display_name", ""),
                "creator": (r.get("fields", {}).get("creator") or {}).get("display_name", ""),
                "responsible_person": (r.get("fields", {}).get("responsible_person") or {}).get("display_name", ""),
                "department": (r.get("fields", {}).get("custom_field_10521") or {}).get("name", ""),
                "version": (r.get("fields", {}).get("td_v2_version") or {}).get("name", ""),
                "create_time": _row_time(r),
            } for r in rows]
            return json.dumps({"success": True, "data": items, "total": total, "page": page_no, "page_size": page_size}, ensure_ascii=False, indent=2)
        except requests.exceptions.RequestException as e:
            return json.dumps({"success": False, "error": str(e)}, ensure_ascii=False, indent=2)

    def get_comments(self, td_key: str) -> str:
        """获取 TD 的评论列表

        GET /api/v1/defect/{id}/comment

        先通过 by_key 接口获取数字 ID，再查评论。
        返回字段：id, author, create_time, content
        """
        err = self._check()
        if err:
            return err
        try:
            resp = self.session.get(self._url(f"defect/by_key/{td_key}"), timeout=30)
            resp.raise_for_status()
            result = resp.json()
            if not result.get("success"):
                return json.dumps({"success": False, "error": result}, ensure_ascii=False, indent=2)
            td_id = result["data"].get("id")
            if not td_id:
                return json.dumps({"success": False, "error": "未找到 TD"}, ensure_ascii=False, indent=2)
        except requests.exceptions.RequestException as e:
            return json.dumps({"success": False, "error": str(e)}, ensure_ascii=False, indent=2)

        try:
            resp = self.session.get(self._url(f"defect/{td_id}/comment"), timeout=30)
            resp.raise_for_status()
            result = resp.json()
            if not result.get("success"):
                return json.dumps({"success": False, "error": result}, ensure_ascii=False, indent=2)
            comments = result.get("data", {}).get("comments", [])
            items = [{
                "id": c.get("id"),
                "author": c.get("creator_name", ""),
                "create_time": c.get("create_time", ""),
                "content": c.get("value", ""),
            } for c in comments]
            return json.dumps({"success": True, "data": items, "total": len(items)}, ensure_ascii=False, indent=2)
        except requests.exceptions.RequestException as e:
            return json.dumps({"success": False, "error": str(e)}, ensure_ascii=False, indent=2)

    # ==================== 内部工具 ====================

    def _url(self, path: str) -> str:
        """构建完整 URL，API Token 模式自动追加 token 查询参数"""
        url = f"{self.base_url}/api/v1/{path}"
        if self.auth_mode == "API Token" and self.api_token:
            sep = "&" if "?" in url else "?"
            url += f"{sep}token={self.api_token}"
        return url

    def _check(self) -> Optional[str]:
        if not self.session:
            return "错误：未连接 TD，请先调用 connect"
        if self.product_id is None:
            return "错误：未设置产品 ID，请先调用 set-product"
        return None


# ==================== CLI 入口 ====================

def main():
    parser = argparse.ArgumentParser(description="TD 缺陷查询工具")
    sub = parser.add_subparsers(dest="cmd", help="子命令")

    p = sub.add_parser("connect", help="认证连接 TD（支持 JWT/Cookie/API Token，session 保存到 config/td_session.json）")
    p.add_argument("--token", required=True, help="JWT Token（eyJ开头）、API Token（UUID格式）或完整 Cookie 字符串")
    p.add_argument("--product-id", type=int, default=None, help="产品ID（可选）")

    sub.add_parser("disconnect", help="断开连接，清除 config/td_session.json")

    p = sub.add_parser("products", help="查询产品列表（可选传关键词过滤）")
    p.add_argument("keyword", nargs="?", default="", help="产品名称关键词")

    p = sub.add_parser("set-product", help="设置产品ID")
    p.add_argument("id", type=int, help="产品ID")

    p = sub.add_parser("get", help="通过 TD 号查询详情")
    p.add_argument("td_key", help="TD 号，如 2026052800245")

    p = sub.add_parser("search", help="多字段搜索缺陷（未指定参数时自动使用配置文件默认筛选）")
    p.add_argument("--keyword", default="", help="标题关键词（模糊）")
    p.add_argument("--version", default="", help="版本名称（精确）")
    p.add_argument("--severity", default="", help="严重程度，如 severity1-4")
    p.add_argument("--status", default="", help="状态名称（精确）")
    p.add_argument("--assignee", default="", help="指派人姓名（模糊）")
    p.add_argument("--creator", default="", help="创建人姓名（模糊），多值请在配置文件 default_filters.creators 中配置")
    p.add_argument("--start-date", default="", help="开始日期（YYYY-MM-DD），过滤 create_time >= 此日期")
    p.add_argument("--page", type=int, default=1, help="页码")
    p.add_argument("--page-size", type=int, default=50, help="每页数量")

    p = sub.add_parser("set-defaults", help="设置默认筛选条件（保存到 config/td_session.json）")
    p.add_argument("--keyword", default="", help="默认标题关键词")
    p.add_argument("--version", default="", help="默认版本名称")
    p.add_argument("--creators", default="", help="默认创建人列表，多个用英文逗号分隔")

    p = sub.add_parser("comments", help="获取 TD 评论")
    p.add_argument("td_key", help="TD 号")

    args = parser.parse_args()
    client = TDClient()
    cmd = args.cmd

    if cmd == "connect":
        print(client.connect(args.token, args.product_id))
    elif cmd == "disconnect":
        print(client.disconnect())
    elif cmd == "products":
        print(client.list_products(args.keyword))
    elif cmd == "set-product":
        print(client.set_product(args.id))
    elif cmd == "get":
        print(client.get_by_id(args.td_key))
    elif cmd == "search":
        print(client.search(
            keyword=args.keyword,
            version=args.version,
            severity=args.severity,
            status=args.status,
            assignee=args.assignee,
            creator=args.creator,
            start_date=args.start_date,
            page_no=args.page,
            page_size=args.page_size,
        ))
    elif cmd == "set-defaults":
        creators = [c.strip() for c in args.creators.split(",") if c.strip()] if args.creators else []
        client.default_filters = {
            "keyword": args.keyword or "",
            "version": args.version or "",
            "creators": creators,
        }
        if not client._save_session():
            print("未连接：默认筛选未保存，请先执行 login")
        else:
            print(f"已保存默认筛选：{client.default_filters}")
    elif cmd == "comments":
        print(client.get_comments(args.td_key))
    else:
        parser.print_help()


if __name__ == "__main__":
    main()