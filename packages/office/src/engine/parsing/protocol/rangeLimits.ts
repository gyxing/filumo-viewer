/** 对齐来源缓存的分块规模，限制单条跨线程消息的大小。 */
export const OFFICE_RANGE_CHUNK_BYTES = 256 * 1024;
/** 读取者共用四个通信槽，避免翻页和字体读取产生无界并发。 */
export const OFFICE_RANGE_CONCURRENCY = 4;
