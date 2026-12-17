import { element } from './resource-elements.js';

export function heading(title) { return element('h3', title); }

export const CATEGORIES = {
    cache: '缓存', chats: '聊天', characters: '角色卡', images: '图片', worlds: '世界书', presets: '酒馆预设',
    config: '配置', regex: '正则', vectors: '向量', backups: '备份', plugins: '扩展', other: '其他',
};
