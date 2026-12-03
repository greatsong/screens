# 라이선스 범위

| 대상 | 라이선스 |
|---|---|
| 코드: `site/*.js`, `site/*.html`, `site/*.css`, `apps-script/`, `scripts/`, `tests/` | MIT (`LICENSE`) |
| 문서: `README.md`, `docs/` | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.ko) |
| 그림과 영상: 캐릭터(`site/guide/`), 아이콘(`site/icons/`, 교표 제외), `site/favicon.ico`, 홍보 영상(`site/promo/`), 송석리가 만든 작품(`site/p/`, `site/projects/`) | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.ko) |

## 다른 조건으로 가져가는 것

다음도 가져가 사용할 수 있습니다. 다만 위 라이선스가 아니라 각 원래 조건을 따릅니다.

- `site/bus/map.webp`: OpenStreetMap 지도로 만든 그림입니다. 화면이나 파일에 "© OpenStreetMap 기여자"를 표시하면 사용할 수 있습니다([ODbL](https://www.openstreetmap.org/copyright/ko)). 자기 학교 지도는 `scripts/build_bus_map.py`로 새로 만듭니다.
- 뉴스 제목과 첫 문장(`site/content.json`의 `news`, `projects/news.json`): 각 언론사의 글이며 원문 링크를 함께 둡니다. 뉴스를 모으는 코드(`scripts/fetch_news.py`)는 MIT이므로 가져가 실행하면 자기 화면에 새 뉴스가 모입니다.
- `site/vendor/`: 각 라이브러리의 라이선스(예: `qrcode-LICENSE.txt`)를 따릅니다.

## 제외

- 학생 작품: `site/projects/index.json`에서 `makerType`이 `student`인 작품과 그 화면 그림입니다. 학생이 저작자이므로 학생의 동의 없이 가져가지 않습니다.
- `site/icons/danggok-logo.jpeg`: 당곡고등학교 교표입니다. 가져간 학교는 자기 학교 교표로 바꿉니다.

## 출처 표시

> 당곡 스크린(screens), 송석리(서울 당곡고등학교), https://github.com/greatsong/screens
