// Optional architectural meaning. Independent of ownership, evidence status
// (manual/confirmed), scene order and the current view's layout.
export const moduleRoles = {
    actor:'使用者', client:'客户端', service:'服务', library:'库', storage:'存储', external:'外部系统', device:'设备',
} as const;
export const relationFlows = {
    call:'调用', data:'数据', event:'事件', depends:'依赖',
} as const;
export type ModuleRole = keyof typeof moduleRoles;
export type RelationFlow = keyof typeof relationFlows;
export function isModuleRole(value:unknown): value is ModuleRole {
    return typeof value === 'string' && Object.hasOwn(moduleRoles,value);
}
export function isRelationFlow(value:unknown): value is RelationFlow {
    return typeof value === 'string' && Object.hasOwn(relationFlows,value);
}
