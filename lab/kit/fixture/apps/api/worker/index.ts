import { total } from '@fixture/core';

export default {
  fetch(): Response {
    return Response.json({ total: total(2, 3) });
  },
};
