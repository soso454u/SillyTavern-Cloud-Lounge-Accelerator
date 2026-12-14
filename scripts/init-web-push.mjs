import { initializeKeys } from '../server/push-storage.js';
import { isAbsolute } from 'node:path';

try {
    const root = process.argv[2];
    if (!root || !isAbsolute(root)) throw Error();
    await initializeKeys(root);
    console.log('VAPID 密钥已保存至酒馆数据目录的 _cloudmoon-push，请备份该私有目录。');
} catch (error) {
    console.error(error.code === 'EEXIST' ? '密钥已存在，未覆盖。' : '初始化失败，请检查 web-push 依赖、酒馆私有数据目录绝对路径和目录权限。');
    process.exitCode = 1;
}
