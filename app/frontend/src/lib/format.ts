import type { SamplePromptItem, UnresolvedReason } from '../types/trip';

export const HCMC_CENTER_LNGLAT: [number, number] = [106.7009, 10.7769];

export const SAMPLE_PROMPTS: SamplePromptItem[] = [
  {
    id: 'coffee-landmark',
    title: 'Bến Thành -> Nhà thờ Đức Bà -> Landmark 81',
    prompt: 'Đi từ Chợ Bến Thành, ghé quán cà phê gần Nhà thờ Đức Bà rồi về Landmark 81',
  },
  {
    id: 'gps-errands',
    title: 'Vị trí hiện tại -> Bitexco -> Hồ Con Rùa',
    prompt: 'Đi từ vị trí hiện tại qua Bitexco Financial Tower rồi đến Hồ Con Rùa',
  },
  {
    id: 'roundtrip-center',
    title: 'Dinh Độc Lập -> Bưu điện TP -> Chợ Bến Thành',
    prompt: 'Bắt đầu từ Dinh Độc Lập, ghé Bưu điện Trung tâm Sài Gòn rồi quay lại điểm xuất phát',
  },
];

export function formatDistanceMeters(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) {
    return '0 m';
  }
  if (meters < 1000) {
    return `${Math.round(meters)} m`;
  }
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatDurationSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return '0 phút';
  }
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  if (totalMinutes < 60) {
    return `${totalMinutes} phút`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours} giờ ${minutes} phút` : `${hours} giờ`;
}

export function formatConfidencePercent(confidence: number | null): string | null {
  if (confidence === null || !Number.isFinite(confidence)) {
    return null;
  }
  return `${Math.round(confidence * 100)}%`;
}

export function formatSourceLabel(source: string | null): string {
  switch (source) {
    case 'gps':
      return 'GPS';
    case 'map_pin':
      return 'Ghim bản đồ';
    case 'postgis_direct':
      return 'PostGIS';
    case 'postgis_street_fallback':
      return 'Tuyến đường';
    case 'postgis_category_nearby':
      return 'Gần địa danh';
    case 'user_candidate':
      return 'Đã chọn';
    default:
      return 'Tọa độ đã xác minh';
  }
}

export function formatUnresolvedReason(reason: UnresolvedReason): string {
  switch (reason) {
    case 'missing_current_location':
      return 'Thiếu GPS hiện tại';
    case 'missing_start_location':
      return 'Thiếu điểm xuất phát';
    case 'category_not_found':
      return 'Không thấy danh mục phù hợp';
    case 'ambiguous':
      return 'Có nhiều địa điểm trùng tên';
    case 'not_found':
    default:
      return 'Chưa tìm thấy chính xác';
  }
}

export function getFriendlyErrorGuidance(code: string | null, fallbackMessage: string): {
  headline: string;
  actionHint: string;
  suggestManualSearch: boolean;
} {
  switch (code) {
    case 'LLM_UNAVAILABLE':
    case 'LLM_CONFIG_ERROR':
      return {
        headline: 'Bộ phân tích ngôn ngữ tạm thời không khả dụng.',
        actionHint:
          'Bạn vẫn giữ nguyên câu lệnh và có thể thử lại hoặc tìm và thêm điểm dừng thủ công qua PostGIS.',
        suggestManualSearch: true,
      };
    case 'RATE_LIMIT_EXCEEDED':
      return {
        headline: 'Bạn đang gửi yêu cầu quá nhanh.',
        actionHint: 'Vui lòng chờ vài giây rồi thử lại. Nội dung bạn đã nhập vẫn được giữ nguyên.',
        suggestManualSearch: false,
      };
    case 'LLM_STOP_COUNT_OUT_OF_RANGE':
    case 'INVALID_TRIP_STOPS':
      return {
        headline: 'Số lượng điểm dừng cần nằm trong khoảng từ 2 đến 15 điểm.',
        actionHint: 'Hãy bổ sung hoặc điều chỉnh danh sách điểm dừng và thử lại.',
        suggestManualSearch: true,
      };
    case 'LLM_EMPTY_PROMPT':
      return {
        headline: 'Vui lòng nhập mô tả hành trình hoặc thêm ít nhất 2 điểm dừng.',
        actionHint: 'Bạn có thể chọn nhanh một ví dụ hoặc dùng GPS để bắt đầu.',
        suggestManualSearch: true,
      };
    case 'NETWORK_ERROR':
      return {
        headline: 'Không thể kết nối đến máy chủ lập lộ trình.',
        actionHint: 'Kiểm tra kết nối mạng rồi nhấn Thử lại. Các điểm dừng của bạn vẫn được giữ nguyên.',
        suggestManualSearch: false,
      };
    default:
      return {
        headline: fallbackMessage || 'Không thể lập lộ trình lúc này.',
        actionHint: 'Thử gửi lại yêu cầu hoặc tìm địa điểm thủ công trên bản đồ.',
        suggestManualSearch: true,
      };
  }
}
