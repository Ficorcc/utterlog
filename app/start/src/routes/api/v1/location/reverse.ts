import { createFileRoute } from '@tanstack/react-router';
import { FootprintServiceError, reverseLocation } from '@backend/services/footprints';
import { requestIp } from '@backend/request-ip';
import { apiFail, apiOk } from '../../../../server/http';
import { checkPublicWriteThrottle } from '../../../../server/public-write-throttle';

export const Route = createFileRoute('/api/v1/location/reverse')({ server: { handlers: {
  GET: async ({ request }) => {
    const query = new URL(request.url).searchParams;
    try {
      // 完全匿名的接口：一次请求最多打三份地图 API（Mapbox / 高德 / 腾讯，都计费）。
      // 按 IP 限流（10 分钟 20 次），免得被人当免费接口刷。
      const throttled = checkPublicWriteThrottle('location:reverse', requestIp(request));
      if (throttled) return throttled;
      return apiOk(await reverseLocation(Number(query.get('lat')), Number(query.get('lng'))));
    } catch (error) {
      if (error instanceof FootprintServiceError) return apiFail(error.status, error.code, error.message);
      throw error;
    }
  },
} } });
