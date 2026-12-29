import { join } from 'node:path';

const data = join(import.meta.dirname, '..', 'data');
export const webDir = join(import.meta.dirname, '..', 'dist');
export const demoFile = process.env.ERP_DEMO_DB ?? join(data, 'erp.db');
export const factoryFile = process.env.ERP_DB ?? join(data, 'my-factory.db');
export const backupDir = process.env.ERP_BACKUP_DIR ?? join(data, 'backups');
export const factoryPort = Number(process.env.PORT ?? 4300);
