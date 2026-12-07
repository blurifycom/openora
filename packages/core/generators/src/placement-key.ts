const identifierRe = /^[A-Za-z_$][\w$]*$/;

export const placementKey = (id: string): string => (identifierRe.test(id) ? id : `'${id}'`);
