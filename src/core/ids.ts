/** Single source of entity ids so every module can mint compatible ids. */
export const uid = () => crypto.randomUUID();
