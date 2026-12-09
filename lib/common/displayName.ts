/** The id of the Bank's own user, which mints streak rewards and seed MPs */
export const BANK_USER_ID = 0;

/**
 * How a user is named in the bank's lists: by first name, as among
 * friends, and the Bank's own user as "the Bank".
 */
export const displayName = (
  user: { id: number; first_name: string },
): string => user.id === BANK_USER_ID ? "the Bank" : user.first_name;
