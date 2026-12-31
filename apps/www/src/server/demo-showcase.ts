// What the public demo sites say and show in the places where the library holds a stand-in: the words and starter photos of
// the demo's trade. Only for the sites under /templates/demoN/site. A shop that takes a demo keeps the library's plain
// stand-ins, so that no product name of an example is ever published as the shop's own.
import { type BuiltinDemo, TRADE_HEADLINES } from '@platform/renderer/builtin-demos'
import { exampleDrawing, exampleWord } from '@platform/renderer/example-content'
import { TRADITIONAL } from '@platform/renderer/section-samples-tw'
import { STARTER_CC0_MEDIA, starterCc0Label } from '@platform/renderer/starter-cc0-media'

export type DemoLocale = 'en' | 'zh-CN' | 'zh-TW' | 'ar'
type Words = readonly [en: string, zh: string, zhTw: string, ar: string]
const AT: Record<DemoLocale, number> = { en: 0, 'zh-CN': 1, 'zh-TW': 2, ar: 3 }

interface Trade {
  /** the trade's headline in Arabic; the other languages stand on the page already */
  readonly headline: string
  /** three product cards: the starter photo (its number) and a name that fits what it shows */
  readonly cards: readonly (readonly [photo: number, name: Words])[]
  readonly categories: readonly [Words, Words, Words]
  readonly productText: Words
  readonly products: Words
  readonly categoriesTitle: Words
  readonly catalog: Words
  readonly process: Words
  readonly cta: Words
  readonly form: Words
}

const TRADES: Readonly<Record<string, Trade>> = {
  lighting: {
    headline: 'إضاءة لمشاريعك',
    cards: [
      [1, ['Pendant lamp', '吊灯', '吊燈', 'مصباح معلق']],
      [2, ['LED bulb', 'LED 灯泡', 'LED 燈泡', 'لمبة LED']],
      [3, ['Harbour floodlight', '港口泛光灯', '港口泛光燈', 'كشاف للموانئ']],
    ],
    categories: [
      ['Indoor lamps', '室内灯具', '室內燈具', 'مصابيح داخلية'],
      ['Bulbs', '灯泡', '燈泡', 'لمبات'],
      ['Outdoor lighting', '户外照明', '戶外照明', 'إضاءة خارجية'],
    ],
    productText: [
      'Ask for sizes, light colour and finish.',
      '可询尺寸、光色和表面处理。',
      '可詢尺寸、光色和表面處理。',
      'اسأل عن المقاسات ولون الضوء والتشطيب.',
    ],
    products: ['Lamps to choose from', '可选灯具', '可選燈具', 'مصابيح للاختيار'],
    categoriesTitle: ['Lighting ranges', '灯具系列', '燈具系列', 'مجموعات الإضاءة'],
    catalog: ['All lamps', '全部灯具', '全部燈具', 'كل المصابيح'],
    process: ['How to order a custom lamp', '怎样定制灯具', '怎樣訂製燈具', 'كيف تطلب مصباحا خاصا'],
    cta: ['Planning a lighting project?', '正在规划照明项目？', '正在規劃照明專案？', 'هل تخطط لمشروع إضاءة؟'],
    form: ['Ask about lamps', '咨询灯具', '洽詢燈具', 'اسأل عن المصابيح'],
  },
  small_appliance: {
    headline: 'أجهزة منزلية لسوقك',
    cards: [
      [4, ['Coffee tool set', '咖啡器具套装', '咖啡器具組', 'طقم أدوات القهوة']],
      [5, ['Countertop oven', '台式烤箱', '桌上型烤箱', 'فرن صغير']],
      [6, ['Spare parts', '备用配件', '備用零件', 'قطع غيار']],
    ],
    categories: [
      ['Coffee and drinks', '咖啡与饮品', '咖啡與飲品', 'القهوة والمشروبات'],
      ['Kitchen appliances', '厨房电器', '廚房電器', 'أجهزة المطبخ'],
      ['Accessories', '配件', '配件', 'ملحقات'],
    ],
    productText: [
      'Ask for voltage, plug type and packaging.',
      '可询电压、插头类型和包装。',
      '可詢電壓、插頭類型和包裝。',
      'اسأل عن الجهد ونوع القابس والتغليف.',
    ],
    products: ['Appliances to choose from', '可选小家电', '可選小家電', 'أجهزة للاختيار'],
    categoriesTitle: ['Appliance ranges', '家电系列', '家電系列', 'مجموعات الأجهزة'],
    catalog: ['All appliances', '全部家电', '全部家電', 'كل الأجهزة'],
    process: ['How to order your own model', '怎样定制机型', '怎樣訂製機型', 'كيف تطلب طرازك الخاص'],
    cta: ['Adding an appliance to your range?', '想给产品线添一款家电？', '想為產品線添一款家電？', 'هل تضيف جهازا إلى منتجاتك؟'],
    form: ['Ask about appliances', '咨询家电', '洽詢家電', 'اسأل عن الأجهزة'],
  },
  machinery: {
    headline: 'آلات لخط إنتاجك',
    cards: [
      [7, ['Pump unit', '泵组', '泵組', 'وحدة مضخة']],
      [8, ['Furnace plant', '炉窑设备', '爐窯設備', 'معدات أفران']],
      [3, ['Lifting equipment', '起重设备', '起重設備', 'معدات رفع']],
    ],
    categories: [
      ['Pumps and drives', '泵与传动', '泵與傳動', 'مضخات ومحركات'],
      ['Process plants', '成套设备', '成套設備', 'وحدات معالجة'],
      ['Lifting', '起重搬运', '起重搬運', 'الرفع'],
    ],
    productText: ['Ask for capacity, power supply and drawings.', '可询产能、电源和图纸。', '可詢產能、電源和圖面。', 'اسأل عن القدرة والتغذية والرسومات.'],
    products: ['Machines to ask about', '可咨询的机械', '可洽詢的機械', 'آلات يمكنك السؤال عنها'],
    categoriesTitle: ['Machine groups', '设备分类', '設備分類', 'فئات الآلات'],
    catalog: ['All machines', '全部设备', '全部設備', 'كل الآلات'],
    process: ['How to order a machine built to your drawing', '怎样按图定制设备', '怎樣按圖訂製設備', 'كيف تطلب آلة حسب رسمك'],
    cta: ['Extending a production line?', '正在扩充生产线？', '正在擴充產線？', 'هل توسع خط الإنتاج؟'],
    form: ['Ask about a machine', '咨询设备', '洽詢設備', 'اسأل عن آلة'],
  },
  furniture: {
    headline: 'أثاث لمساحاتك',
    cards: [
      [10, ['Meeting table', '会议桌', '會議桌', 'طاولة اجتماعات']],
      [11, ['Dining set', '餐桌椅组合', '餐桌椅組', 'طقم طعام']],
      [12, ['Cane chair', '藤面椅', '藤面椅', 'كرسي خيزران']],
    ],
    categories: [
      ['Office furniture', '办公家具', '辦公家具', 'أثاث مكتبي'],
      ['Restaurant furniture', '餐厅家具', '餐廳家具', 'أثاث المطاعم'],
      ['Chairs', '座椅', '座椅', 'كراسي'],
    ],
    productText: [
      'Ask for dimensions, materials and finish.',
      '可询尺寸、材料和表面处理。',
      '可詢尺寸、材料和表面處理。',
      'اسأل عن الأبعاد والخامات والتشطيب.',
    ],
    products: ['Pieces to choose from', '可选家具', '可選家具', 'قطع للاختيار'],
    categoriesTitle: ['Furniture for each room', '按空间挑家具', '依空間挑家具', 'أثاث لكل غرفة'],
    catalog: ['All furniture', '全部家具', '全部家具', 'كل الأثاث'],
    process: ['How to order furniture to your plan', '怎样按方案定制家具', '怎樣按方案訂製家具', 'كيف تطلب أثاثا حسب مخططك'],
    cta: ['Furnishing a space?', '正在布置空间？', '正在布置空間？', 'هل تؤثث مكانا؟'],
    form: ['Ask about furniture', '咨询家具', '洽詢家具', 'اسأل عن الأثاث'],
  },
  textiles: {
    headline: 'منسوجات لمجموعتك',
    cards: [
      [13, ['Patterned fabric', '印花面料', '印花布料', 'قماش مزخرف']],
      [14, ['Embroidered garment', '刺绣服装', '刺繡服裝', 'ثوب مطرز']],
      [15, ['Ready-to-wear', '成衣', '成衣', 'ملابس جاهزة']],
    ],
    categories: [
      ['Fabrics', '面料', '布料', 'أقمشة'],
      ['Embroidery', '刺绣', '刺繡', 'تطريز'],
      ['Garments', '服装', '服裝', 'ملابس'],
    ],
    productText: ['Ask for composition, weight and colours.', '可询成分、克重和颜色。', '可詢成分、克重和顏色。', 'اسأل عن التركيب والوزن والألوان.'],
    products: ['Textiles to choose from', '可选纺织品', '可選紡織品', 'منسوجات للاختيار'],
    categoriesTitle: ['Fabrics and garments', '面料与服装', '布料與服裝', 'أقمشة وملابس'],
    catalog: ['All textiles', '全部纺织品', '全部紡織品', 'كل المنسوجات'],
    process: ['How to order your own design', '怎样定制花型与款式', '怎樣訂製花型與款式', 'كيف تطلب تصميمك الخاص'],
    cta: ['Planning a collection?', '正在筹备新系列？', '正在籌備新系列？', 'هل تحضر مجموعة جديدة؟'],
    form: ['Ask about textiles', '咨询面料与服装', '洽詢布料與服裝', 'اسأل عن المنسوجات'],
  },
  auto_parts: {
    headline: 'قطع سيارات لعملائك',
    cards: [
      [16, ['Signal lamp', '信号灯', '訊號燈', 'مصباح إشارة']],
      [17, ['Steering wheel', '方向盘', '方向盤', 'عجلة قيادة']],
      [18, ['Fleet service parts', '车队维保件', '車隊維保件', 'قطع صيانة الأساطيل']],
    ],
    categories: [
      ['Lamps and signals', '车灯与信号', '車燈與訊號', 'مصابيح وإشارات'],
      ['Cab and controls', '驾驶室与操控', '駕駛室與操控', 'المقصورة والتحكم'],
      ['Fleet supply', '车队供货', '車隊供貨', 'تزويد الأساطيل'],
    ],
    productText: ['Ask with the vehicle model and part number.', '询价请附车型和零件号。', '詢價請附車型和料號。', 'أرسل طراز المركبة ورقم القطعة.'],
    products: ['Parts to ask about', '可咨询的配件', '可洽詢的配件', 'قطع يمكنك السؤال عنها'],
    categoriesTitle: ['Parts by system', '按系统找配件', '依系統找配件', 'القطع حسب النظام'],
    catalog: ['All parts', '全部配件', '全部配件', 'كل القطع'],
    process: ['How to order a part from your sample', '怎样来样定制配件', '怎樣來樣訂製配件', 'كيف تطلب قطعة حسب عينتك'],
    cta: ['Looking for a part?', '在找配件？', '在找配件？', 'هل تبحث عن قطعة؟'],
    form: ['Ask about parts', '咨询配件', '洽詢配件', 'اسأل عن القطع'],
  },
  electronics: {
    headline: 'إلكترونيات لخط منتجاتك',
    cards: [
      [19, ['Circuit board', '电路板', '電路板', 'لوحة دارة']],
      [21, ['Rack cabling', '机柜布线组件', '機櫃布線組件', 'توصيلات الخزائن']],
      [6, ['Component kit', '元器件套装', '元件套組', 'طقم مكونات']],
    ],
    categories: [
      ['Boards', '板卡', '板卡', 'لوحات'],
      ['Cables and racks', '线缆与机柜', '線纜與機櫃', 'كابلات وخزائن'],
      ['Components', '元器件', '電子元件', 'مكونات'],
    ],
    productText: ['Ask for the data sheet and quantities.', '可索取规格书，询数量。', '可索取規格書，詢數量。', 'اطلب ورقة البيانات والكميات.'],
    products: ['Electronics to ask about', '可咨询的电子产品', '可洽詢的電子產品', 'منتجات إلكترونية'],
    categoriesTitle: ['Boards, cables and parts', '板卡、线缆与元件', '板卡、線纜與元件', 'لوحات وكابلات وقطع'],
    catalog: ['All electronics', '全部电子产品', '全部電子產品', 'كل الإلكترونيات'],
    process: ['How to order a board from your design', '怎样按设计打样定制', '怎樣按設計打樣訂製', 'كيف تطلب لوحة حسب تصميمك'],
    cta: ['Designing a new product?', '正在开发新产品？', '正在開發新產品？', 'هل تصمم منتجا جديدا؟'],
    form: ['Ask about electronics', '咨询电子产品', '洽詢電子產品', 'اسأل عن الإلكترونيات'],
  },
  building_materials: {
    headline: 'مواد بناء لمشروعك القادم',
    cards: [
      [22, ['Relief tile', '浮雕瓷砖', '浮雕磁磚', 'بلاط منقوش']],
      [23, ['Facade panel', '外墙板', '外牆板', 'ألواح واجهات']],
      [24, ['Scaffolding system', '脚手架系统', '鷹架系統', 'نظام سقالات']],
    ],
    categories: [
      ['Tiles', '瓷砖', '磁磚', 'بلاط'],
      ['Facades', '幕墙外墙', '帷幕外牆', 'واجهات'],
      ['Site equipment', '工地设备', '工地設備', 'معدات الموقع'],
    ],
    productText: ['Ask for sizes, surface and quantity per area.', '可询规格、表面和用量。', '可詢規格、表面和用量。', 'اسأل عن المقاسات والسطح والكمية.'],
    products: ['Materials to choose from', '可选建材', '可選建材', 'مواد للاختيار'],
    categoriesTitle: ['Materials by use', '按用途选建材', '依用途選建材', 'المواد حسب الاستخدام'],
    catalog: ['All materials', '全部建材', '全部建材', 'كل المواد'],
    process: ['How to order to your project plan', '怎样按工程图定制', '怎樣按工程圖訂製', 'كيف تطلب حسب مخطط مشروعك'],
    cta: ['Pricing a building project?', '正在为工程做预算？', '正在為工程做預算？', 'هل تسعر مشروع بناء؟'],
    form: ['Ask about materials', '咨询建材', '洽詢建材', 'اسأل عن المواد'],
  },
  packaging: {
    headline: 'تغليف لمنتجاتك',
    cards: [
      [25, ['Amber bottle', '棕色精油瓶', '棕色精油瓶', 'قارورة كهرمانية']],
      [26, ['Glass bottle', '玻璃瓶', '玻璃瓶', 'زجاجة']],
      [27, ['Printed box', '印花盒', '印花盒', 'علبة مطبوعة']],
    ],
    categories: [
      ['Cosmetic bottles', '化妆品瓶', '化妝品瓶', 'قوارير التجميل'],
      ['Glass packaging', '玻璃包装', '玻璃包裝', 'عبوات زجاجية'],
      ['Gift boxes', '礼盒', '禮盒', 'علب هدايا'],
    ],
    productText: ['Ask for volume, closure and printing.', '可询容量、瓶盖和印刷。', '可詢容量、瓶蓋和印刷。', 'اسأل عن السعة والغطاء والطباعة.'],
    products: ['Packaging to choose from', '可选包装', '可選包裝', 'عبوات للاختيار'],
    categoriesTitle: ['Bottles and boxes', '瓶与盒', '瓶與盒', 'قوارير وعلب'],
    catalog: ['All packaging', '全部包装', '全部包裝', 'كل العبوات'],
    process: ['How to order printed packaging', '怎样定制印刷包装', '怎樣訂製印刷包裝', 'كيف تطلب تغليفا مطبوعا'],
    cta: ['Packing a new product?', '新品需要包装？', '新品需要包裝？', 'هل تغلف منتجا جديدا؟'],
    form: ['Ask about packaging', '咨询包装', '洽詢包裝', 'اسأل عن التغليف'],
  },
  beauty_personal_care: {
    headline: 'منتجات تجميل لعلامتك',
    cards: [
      [28, ['Serum vial', '精华小瓶', '精華小瓶', 'قارورة سيروم']],
      [29, ['Spa towel set', '水疗毛巾组', '水療毛巾組', 'طقم مناشف سبا']],
      [30, ['Bath salts', '浴盐', '浴鹽', 'أملاح الاستحمام']],
    ],
    categories: [
      ['Skin care', '护肤', '護膚', 'العناية بالبشرة'],
      ['Spa accessories', '水疗用品', '水療用品', 'مستلزمات السبا'],
      ['Bath and body', '沐浴身体', '沐浴身體', 'الاستحمام والجسم'],
    ],
    productText: [
      'Ask for ingredients, sizes and private label.',
      '可询成分、规格和贴牌。',
      '可詢成分、規格和貼牌。',
      'اسأل عن المكونات والأحجام والعلامة الخاصة.',
    ],
    products: ['Products for your label', '可做您品牌的产品', '可做您品牌的產品', 'منتجات لعلامتك'],
    categoriesTitle: ['Care ranges', '个护系列', '個護系列', 'مجموعات العناية'],
    catalog: ['All care products', '全部个护产品', '全部個護產品', 'كل منتجات العناية'],
    process: ['How to start your private label', '怎样做自有品牌', '怎樣做自有品牌', 'كيف تبدأ علامتك الخاصة'],
    cta: ['Launching a care line?', '准备推出个护系列？', '準備推出個護系列？', 'هل تطلق خط عناية؟'],
    form: ['Ask about care products', '咨询个护产品', '洽詢個護產品', 'اسأل عن منتجات العناية'],
  },
}

/** The line under each demo's headline and the words of its button */
const OPENINGS: Readonly<Record<string, readonly [line: Words, button: Words]>> = {
  demo1: [
    [
      'Pendants, bulbs and outdoor lights. Send the room plan and we will talk through it.',
      '吊灯、灯泡和户外灯。把空间图发来，我们一起看。',
      '吊燈、燈泡和戶外燈。把空間圖傳來，我們一起看。',
      'مصابيح معلقة ولمبات وإضاءة خارجية. أرسل مخطط المكان.',
    ],
    ['Send your room plan', '发送空间图', '傳送空間圖', 'أرسل مخططك'],
  ],
  demo11: [
    [
      'Light for halls, streets and docks. Tell us the mounting height and the hours it runs.',
      '厂房、道路和码头用灯。请告诉安装高度和点亮时长。',
      '廠房、道路和碼頭用燈。請告訴安裝高度和點亮時數。',
      'إضاءة للقاعات والشوارع والأرصفة. أخبرنا بالارتفاع وساعات التشغيل.',
    ],
    ['Ask for a lighting quote', '索取照明报价', '索取照明報價', 'اطلب عرض سعر'],
  ],
  demo2: [
    [
      'Pumps, furnace parts and lifting gear. Send the capacity you need per hour.',
      '泵、炉窑部件和起重装置。请告诉每小时需要的产能。',
      '泵、爐窯部件和起重裝置。請告訴每小時需要的產能。',
      'مضخات وأجزاء أفران ومعدات رفع. أرسل القدرة المطلوبة في الساعة.',
    ],
    ['Send your line data', '发送产线参数', '傳送產線參數', 'أرسل بيانات الخط'],
  ],
  demo12: [
    [
      'Built from your drawing or an old part. Attach the file and the quantity.',
      '按图纸或旧件制作。请附文件和数量。',
      '按圖面或舊件製作。請附檔案和數量。',
      'تصنيع حسب رسمك أو قطعة قديمة. أرفق الملف والكمية.',
    ],
    ['Send your drawing', '发送图纸', '傳送圖面', 'أرسل الرسم'],
  ],
  demo3: [
    [
      'Chairs, tables and sets for homes, cafés and hotels. Tell us about the room.',
      '住宅、咖啡馆和酒店用桌椅。说说您的空间。',
      '住宅、咖啡館和飯店用桌椅。說說您的空間。',
      'كراس وطاولات وأطقم للمنازل والمقاهي والفنادق.',
    ],
    ['Tell us about the room', '说说您的空间', '說說您的空間', 'صف لنا المكان'],
  ],
  demo13: [
    [
      'Quiet office and lounge pieces. Send the floor plan and the finish you like.',
      '简洁的办公与休闲家具。发来平面图和喜欢的饰面。',
      '簡潔的辦公與休閒家具。傳來平面圖和喜歡的飾面。',
      'قطع هادئة للمكاتب والاستراحات. أرسل المخطط والتشطيب.',
    ],
    ['Send your floor plan', '发送平面图', '傳送平面圖', 'أرسل المخطط الأرضي'],
  ],
  demo4: [
    [
      'Patterned cloth and embroidery. Send a swatch or a photo of the pattern.',
      '印花面料与刺绣。寄来色卡或花型照片。',
      '印花布料與刺繡。寄來色卡或花型照片。',
      'أقمشة مزخرفة وتطريز. أرسل عينة أو صورة للنقشة.',
    ],
    ['Send a swatch photo', '发送花样照片', '傳送花樣照片', 'أرسل صورة العينة'],
  ],
  demo14: [
    [
      'Silk and ready-to-wear for your next season. Tell us the sizes and colours.',
      '下一季的丝绸与成衣。告诉我们尺码和颜色。',
      '下一季的絲綢與成衣。告訴我們尺碼和顏色。',
      'حرير وملابس جاهزة لموسمك القادم. أخبرنا بالمقاسات والألوان.',
    ],
    ['Plan your season', '规划新一季', '規劃新一季', 'خطط لموسمك'],
  ],
  demo5: [
    [
      'Boards and assemblies made to your design. Send the files you have.',
      '按您的设计做板卡与组装。把现有文件发来。',
      '按您的設計做板卡與組裝。把現有檔案傳來。',
      'لوحات وتجميعات حسب تصميمك. أرسل ملفاتك.',
    ],
    ['Send your design files', '发送设计文件', '傳送設計檔案', 'أرسل ملفات التصميم'],
  ],
  demo15: [
    [
      'Cabling and rack parts for server rooms. Tell us lengths and connectors.',
      '机房布线和机柜部件。请告诉长度和接头。',
      '機房布線和機櫃部件。請告訴長度和接頭。',
      'كابلات وأجزاء خزائن لغرف الخوادم. أخبرنا بالأطوال والوصلات.',
    ],
    ['Ask for a data sheet', '索取规格书', '索取規格書', 'اطلب ورقة البيانات'],
  ],
  demo6: [
    [
      'Skin and bath care under your own label. Start with the sample you have in mind.',
      '用您自己的品牌做护肤与沐浴产品。从想要的样品开始。',
      '用您自己的品牌做護膚與沐浴產品。從想要的樣品開始。',
      'عناية بالبشرة والاستحمام بعلامتك. ابدأ بالعينة التي تريدها.',
    ],
    ['Ask for samples', '索取样品', '索取樣品', 'اطلب عينات'],
  ],
  demo16: [
    [
      'Serums, oils and evening care. Tell us the scent, the size and the bottle.',
      '精华、精油和晚间护理。告诉我们香型、容量和瓶型。',
      '精華、精油和晚間護理。告訴我們香型、容量和瓶型。',
      'سيرومات وزيوت وعناية مسائية. أخبرنا بالعطر والحجم والقارورة.',
    ],
    ['Describe your range', '描述您的系列', '描述您的系列', 'صف مجموعتك'],
  ],
  demo7: [
    [
      'Panels, tiles and site equipment. Send the drawings and the area to cover.',
      '板材、瓷砖和工地设备。发来图纸和铺装面积。',
      '板材、磁磚和工地設備。傳來圖面和鋪裝面積。',
      'ألواح وبلاط ومعدات موقع. أرسل الرسومات والمساحة.',
    ],
    ['Send your drawings', '发送工程图纸', '傳送工程圖面', 'أرسل الرسومات'],
  ],
  demo17: [
    [
      'Glazed and fired tiles for walls and floors. Tell us the colour and the area.',
      '墙地用釉面砖。告诉我们颜色和面积。',
      '牆地用釉面磚。告訴我們顏色和面積。',
      'بلاط مزجج للجدران والأرضيات. أخبرنا باللون والمساحة.',
    ],
    ['Ask for tile samples', '索取瓷砖样板', '索取磁磚樣板', 'اطلب عينات بلاط'],
  ],
  demo8: [
    [
      'Lamps, cab parts and fleet supply. Send the vehicle model and the part number.',
      '车灯、驾驶室件和车队供货。请发车型和零件号。',
      '車燈、駕駛室件和車隊供貨。請傳車型和料號。',
      'مصابيح وأجزاء مقصورة وتزويد أساطيل. أرسل الطراز ورقم القطعة.',
    ],
    ['Check a part number', '查询零件号', '查詢料號', 'تحقق من رقم القطعة'],
  ],
  demo18: [
    [
      'Replacement parts for workshops and distributors. Send a list or a photo.',
      '面向修理厂和经销商的替换件。发清单或照片。',
      '面向修車廠和經銷商的替換件。傳清單或照片。',
      'قطع بديلة للورش والموزعين. أرسل قائمة أو صورة.',
    ],
    ['Send your parts list', '发送配件清单', '傳送配件清單', 'أرسل قائمة القطع'],
  ],
  demo9: [
    [
      'Bottles and boxes for cosmetics and food. Tell us what goes inside.',
      '化妆品和食品用瓶盒。告诉我们装什么。',
      '化妝品和食品用瓶盒。告訴我們裝什麼。',
      'قوارير وعلب لمستحضرات التجميل والأغذية. ماذا ستحتوي؟',
    ],
    ['Tell us what goes inside', '说说装什么', '說說裝什麼', 'أخبرنا بالمحتوى'],
  ],
  demo19: [
    [
      'Printed gift boxes and jars in small and large runs. Send the artwork.',
      '印花礼盒与罐子，批量可大可小。发来设计稿。',
      '印花禮盒與罐子，批量可大可小。傳來設計稿。',
      'علب هدايا ومرطبانات مطبوعة بكميات صغيرة أو كبيرة.',
    ],
    ['Send your artwork', '发送设计稿', '傳送設計稿', 'أرسل التصميم'],
  ],
  demo10: [
    [
      'Kitchen and coffee appliances for your shelves. Tell us your market and plug type.',
      '厨房与咖啡电器。告诉我们销售市场和插头类型。',
      '廚房與咖啡電器。告訴我們銷售市場和插頭類型。',
      'أجهزة مطبخ وقهوة. أخبرنا بسوقك ونوع القابس.',
    ],
    ['Ask about a model', '咨询机型', '洽詢機型', 'اسأل عن طراز'],
  ],
  demo20: [
    [
      'Coffee gear and countertop appliances. Compare the details, then send your list.',
      '咖啡器具与台式电器。先看参数，再发清单。',
      '咖啡器具與桌上型電器。先看參數，再傳清單。',
      'معدات قهوة وأجهزة صغيرة. قارن ثم أرسل قائمتك.',
    ],
    ['Send your model list', '发送机型清单', '傳送機型清單', 'أرسل قائمة الطرازات'],
  ],
}

/** The library's words a demo says in its own way: what stands on the page, by language, and what stands there instead */
function replacements(trade: Trade, demo: BuiltinDemo, locale: DemoLocale): ReadonlyMap<string, string> {
  const [line, button] = OPENINGS[demo.id] as readonly [Words, Words]
  // a page in Arabic starts from the English samples
  const said = (en: string, zh: string) => (locale === 'zh-CN' ? zh : locale === 'zh-TW' ? (TRADITIONAL[zh] ?? zh) : en)
  const headline = TRADE_HEADLINES[demo.industry] as readonly [string, string, string]
  const pairs: [string, Words][] = [
    [said('Browse our products, or send us your drawing, quantity and questions.', '浏览我们的产品，或把图纸、数量和问题发给我们。'), line],
    [said('Send an inquiry', '发送询盘'), button],
    [said('Our products', '我们的产品'), trade.products],
    [said('Product categories', '产品分类'), trade.categoriesTitle],
    [said('All products', '全部产品'), trade.catalog],
    [said('How to start a custom order', '怎样开始定制'), trade.process],
    [said('Have a project in mind?', '有项目计划？'), trade.cta],
    [said('Send us an inquiry', '发送询盘'), trade.form],
    [exampleWord('productText', locale === 'ar' ? 'en' : locale), trade.productText],
    [exampleWord('productText', locale), trade.productText],
  ]
  if (locale === 'ar') pairs.push([headline[0], [headline[0], headline[1], headline[2], trade.headline]])
  return new Map(pairs.map(([from, to]) => [from, to[AT[locale]] as string]))
}

const photo = (n: number) => STARTER_CC0_MEDIA[n - 1] as (typeof STARTER_CC0_MEDIA)[number]
/** Photos that show no one trade's goods: cranes on a waterfront, shelves of boxes */
const NEUTRAL = [3, 6]
const DRAWN = [1, 2, 3, 4, 7, 8, 9].map((n) => exampleDrawing(`00000000-0000-4000-8000-0000000e000${n}`)?.src)
const PRODUCT_DRAWINGS = DRAWN.slice(1, 4)

/**
 * Puts the trade's words and photos where a compiled page of a demo holds a stand-in. Drawings of people and logos stay: no
 * starter photo shows either.
 */
export function dressDemoPage(html: string, demo: BuiltinDemo, locale: DemoLocale): string {
  const trade = TRADES[demo.industry] as Trade
  const at = AT[locale]
  const exampleName = [exampleWord('product', 'en'), exampleWord('product', locale)]
  const categoryName = locale === 'zh-CN' ? '分类名称' : locale === 'zh-TW' ? (TRADITIONAL.分类名称 ?? '分类名称') : 'Category name'

  // the fourth card of a row has no photo of its own left
  let inRow = 0
  let end = -1
  let page = html.replace(
    /<article class="card"><img [^>]*><div class="card-body"><h3>([^<]*)<\/h3>[\s\S]*?<\/article>/g,
    (card, name: string, from: number) => {
      if (!exampleName.includes(name)) return card
      inRow = from === end ? inRow + 1 : 1
      end = from + card.length
      return inRow > trade.cards.length ? '' : card
    },
  )

  // names of the things on sale stand with their own photo, so that each name fits what is seen
  let product = 0
  const sells = new RegExp(`<img [^>]*>(?=(?:(?!<img ).)*?<h3>(?:${exampleName.join('|')})</h3>)`, 'gs')
  const named = new Map<number, number>()
  for (const found of page.matchAll(sells))
    if (PRODUCT_DRAWINGS.includes(/ src="([^"]*)"/.exec(found[0])?.[1])) named.set(found.index, product++ % trade.cards.length)
  // where products are shown with their pictures, the categories beside them are words
  const categoriesDrawn = named.size === 0

  const images = [...page.matchAll(/<img [^>]*>/g)]
  const own = STARTER_CC0_MEDIA.filter((item) => item.industry === demo.industry).map((item) => STARTER_CC0_MEDIA.indexOf(item) + 1)
  const pool = [...new Set([...trade.cards.map(([n]) => n), ...own, ...NEUTRAL])].filter((n) => n !== 9 && n !== 20)
  if (Number(demo.id.slice(4)) > 10) pool.reverse()
  const shown: (number | undefined)[] = images.map((image) => {
    const known = STARTER_CC0_MEDIA.findIndex((item) => image[0].includes(item.publicPath))
    if (known >= 0) return known + 1
    const card = named.get(image.index)
    return card === undefined ? undefined : trade.cards[card]?.[0]
  })
  /** the photo seen longest ago, or not at all, from here in both directions */
  const freshest = (here: number, among: readonly number[]): number => {
    const distance = (n: number) => Math.min(99, ...shown.map((other, i) => (other === n ? Math.abs(i - here) : 99)))
    return among.reduce((best, n) => (distance(n) > distance(best) ? n : best), among[0] as number)
  }

  let index = -1
  let category = 0
  page = page.replace(/<img [^>]*>/g, (image) => {
    index += 1
    const src = / src="([^"]*)"/.exec(image)?.[1]
    if (!DRAWN.includes(src)) return image
    const rest = page.slice(images[index]?.index, images[index + 1]?.index)
    const isCategory = rest.includes(`>${categoryName}<`)
    if (isCategory && !categoriesDrawn) return ''
    // cranes and shelves may stand for a story, a post or the works, never for the goods themselves
    const section = [...page.slice(0, images[index]?.index).matchAll(/class="block-([a-z-]+)/g)].at(-1)?.[1] ?? ''
    const among = /^(article|social-feed|factory|case-)/.test(section) ? pool : pool.filter((n) => own.includes(n))
    shown[index] ??= isCategory ? trade.cards[category++ % trade.cards.length]?.[0] : freshest(index, among)
    const item = photo(shown[index] as number)
    return image
      .replace(/ src="[^"]*"/, ` src="${item.publicPath}"`)
      .replace(/ alt="[^"]*"/, ` alt="${starterCc0Label(item, locale === 'ar' ? 'en' : locale)}"`)
      .replace(/ width="[^"]*"/, ` width="${item.width}"`)
      .replace(/ height="[^"]*"/, ` height="${item.height}"`)
  })

  let sold = 0
  page = page.replace(new RegExp(`(?<=>|: )(?:${exampleName.join('|')})(?=<|")`, 'g'), () => trade.cards[sold++ % trade.cards.length]?.[1][at] as string)
  let listed = 0
  page = page.replace(new RegExp(`(?<=>)${categoryName}(?=<)`, 'g'), () => trade.categories[listed++ % trade.categories.length]?.[at] as string)
  const words = replacements(trade, demo, locale)
  return page.replace(/>([^<>]+)</g, (all, text: string) => {
    const instead = words.get(text)
    return instead === undefined ? all : `>${instead}<`
  })
}
