/**
 * Product / routing knobs (not secrets — secrets stay in .env).
 */
export default {
  search: {
    maxResults: 3,
    priceFlex: 1.1,
    preferRentType: 'R2R',
    preferCategory: 'A',
  },
  classify: {
    superTargetDays: 30,
    maxDays: 60,
    unlimitedBudget: 99999,
  },
};
