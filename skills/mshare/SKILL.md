---
name: mshare
description: 使用 mshare CLI 将静态 HTML、架构图或 Live Demo 发布到自托管的受控分享网关，默认带口令保护与自动过期。适用于需要安全分享内部预览链接、续期、轮换口令或下线的场景。
---

# mshare 受控分享发布技能

## 核心安全护栏

- **禁止默认公开**：除非用户明确要求公开，否则绝不传 `--public` 或 `--mode public`。
- **必须带过期时间**：默认 `7d`，除非用户显式要求长期保留，否则不传 `--ttl never`。
- **路径型相对路径检查**：网关采用路径型访问（`https://<your-domain>/<slug>/`），发布前确认静态资源引用使用相对路径 `./` 而非根路径 `/`（或明确构建 `base: "./"`）。

## 常用命令

```bash
# 首次配置自托管网关地址与管理员口令
mshare login --url https://<your-domain> --token <ADMIN_TOKEN>

# 发布目录或单文件 HTML（单文件自动映射为 index.html）
mshare deploy ./dist --slug <slug> --ttl 7d

# 查看所有在线 / 已过期分享项
mshare list

# 续期或轮换口令
mshare update <slug> --ttl 14d --rotate-token

# 立即下线或彻底删除
mshare revoke <slug>
mshare delete <slug>
```

## 交付检查

1. 发布完成后，向用户返回完整带口令的分享链接、访问模式与过期时间。
2. 告知用户也可在 `https://<your-domain>/_portal` 可视化管理、一键复制链接或随时下线。
