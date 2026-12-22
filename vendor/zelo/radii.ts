/** 管理后台普通圆角：公共外观三组（容器 / 按钮 / 输入框）均为 4–20px；头像、圆形图标与开关保留原形。 */
export const ADMIN_UI_CORNER_RADIUS_MIN = 4;

export const ADMIN_UI_CORNER_RADIUS_MAX = 20;

/** 已发行旧 Core 客户端渠道 OpenAPI 兼容上限（16px）；公共外观接口与管理后台统一使用 ADMIN_UI_CORNER_RADIUS_MAX（20px）。 */
export const ADMIN_UI_CORNER_RADIUS_CONTROL_MAX = 16;

export const ADMIN_UI_CORNER_RADIUS_DEFAULT = 12;

/** UIArc Metrics Dashboard / Product listing Screen 的角色默认值。 */
export const ADMIN_UI_CORNER_RADIUS_DEFAULTS = { container: 12, button: 8, input: 8 } as const;
