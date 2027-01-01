// What the public demo sites say and show in the places where the library holds a stand-in: the words and starter photos of
// the demo's trade. Only for the sites under /templates/demoN/site. A shop that takes a demo keeps the library's plain
// stand-ins, so that no product name of an example is ever published as the shop's own.
import { type BuiltinDemo, DEMO_HEADLINES } from '@platform/renderer/builtin-demos'
import { exampleDrawing, exampleWord } from '@platform/renderer/example-content'
import { TRADITIONAL } from '@platform/renderer/section-samples-tw'
import { STARTER_CC0_MEDIA, STARTER_NOT_GOODS, starterCc0Label, starterGoodsPhotos } from '@platform/renderer/starter-cc0-media'

export type DemoLocale = 'en' | 'zh-CN' | 'zh-TW' | 'ar'
type Words = readonly [en: string, zh: string, zhTw: string, ar: string]
const AT: Record<DemoLocale, number> = { en: 0, 'zh-CN': 1, 'zh-TW': 2, ar: 3 }

interface Trade {
  /** three product cards: names that fit the trade's goods photos (starterGoodsPhotos), in their order */
  readonly names: readonly [Words, Words, Words]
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
    names: [
      ['Pendant lamp', '吊灯', '吊燈', 'مصباح معلق'],
      ['LED bulb', 'LED 灯泡', 'LED 燈泡', 'لمبة LED'],
      ['Harbour crane', '港口起重机', '港口起重機', 'رافعة الميناء'],
    ],
    categories: [
      ['Indoor lamps', '室内灯具', '室內燈具', 'مصابيح داخلية'],
      ['Bulbs', '灯泡', '燈泡', 'لمبات'],
      ['Docks and ports', '码头与港口', '碼頭與港口', 'الأرصفة والموانئ'],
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
    names: [
      ['Coffee tool set', '咖啡器具套装', '咖啡器具組', 'طقم أدوات القهوة'],
      ['Countertop oven', '台式烤箱', '桌上型烤箱', 'فرن صغير'],
      ['Spare parts', '备用配件', '備用零件', 'قطع غيار'],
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
    names: [
      ['Pump unit', '泵组', '泵組', 'وحدة مضخة'],
      ['Furnace plant', '炉窑设备', '爐窯設備', 'معدات أفران'],
      ['Lifting equipment', '起重设备', '起重設備', 'معدات رفع'],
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
    process: ['How to order a machine from a drawing', '怎样按图定制设备', '怎樣按圖訂製設備', 'كيف تطلب آلة حسب رسمك'],
    cta: ['Extending a production line?', '正在扩充生产线？', '正在擴充產線？', 'هل توسع خط الإنتاج؟'],
    form: ['Ask about a machine', '咨询设备', '洽詢設備', 'اسأل عن آلة'],
  },
  furniture: {
    names: [
      ['Meeting table', '会议桌', '會議桌', 'طاولة اجتماعات'],
      ['Dining set', '餐桌椅组合', '餐桌椅組', 'طقم طعام'],
      ['Cane chair', '藤面椅', '藤面椅', 'كرسي خيزران'],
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
    names: [
      ['Patterned fabric', '印花面料', '印花布料', 'قماش مزخرف'],
      ['Embroidered garment', '刺绣服装', '刺繡服裝', 'ثوب مطرز'],
      ['Ready-to-wear', '成衣', '成衣', 'ملابس جاهزة'],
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
    names: [
      ['Signal lamp', '信号灯', '訊號燈', 'مصباح إشارة'],
      ['Steering wheel', '方向盘', '方向盤', 'عجلة قيادة'],
      ['Fleet service parts', '车队维保件', '車隊維保件', 'قطع صيانة الأساطيل'],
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
    names: [
      ['Circuit board', '电路板', '電路板', 'لوحة دارة'],
      ['Rack cabling', '机柜布线组件', '機櫃布線組件', 'توصيلات الخزائن'],
      ['Component kit', '元器件套装', '元件套組', 'طقم مكونات'],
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
    names: [
      ['Relief tile', '浮雕瓷砖', '浮雕磁磚', 'بلاط منقوش'],
      ['Facade panel', '外墙板', '外牆板', 'ألواح واجهات'],
      ['Scaffolding system', '脚手架系统', '鷹架系統', 'نظام سقالات'],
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
    names: [
      ['Amber bottle', '棕色精油瓶', '棕色精油瓶', 'قارورة كهرمانية'],
      ['Glass bottle', '玻璃瓶', '玻璃瓶', 'زجاجة'],
      ['Printed box', '印花盒', '印花盒', 'علبة مطبوعة'],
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
    names: [
      ['Serum vial', '精华小瓶', '精華小瓶', 'قارورة سيروم'],
      ['Spa towel set', '水疗毛巾组', '水療毛巾組', 'طقم مناشف سبا'],
      ['Bath salts', '浴盐', '浴鹽', 'أملاح الاستحمام'],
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
    products: ['Care products to choose from', '可选个护产品', '可選個護產品', 'منتجات عناية للاختيار'],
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
      'Pendants, bulbs and outdoor lights. Send the room plan and the mounting heights.',
      '吊灯、灯泡和户外灯。请发空间图和安装高度。',
      '吊燈、燈泡和戶外燈。請傳空間圖和安裝高度。',
      'مصابيح معلقة ولمبات وإضاءة خارجية. أرسل مخطط المكان وارتفاعات التركيب.',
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
      'Have a drawing or an old part? Attach the file or a photo, and the quantity.',
      '有图纸或旧件？请附文件或照片，并写明数量。',
      '有圖面或舊件？請附檔案或照片，並寫明數量。',
      'لديك رسم أو قطعة قديمة؟ أرفق الملف أو صورة مع الكمية.',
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
      'Boards and assemblies. Send your design files and the quantities.',
      '板卡与组装件。请发设计文件和数量。',
      '板卡與組裝件。請傳設計檔案和數量。',
      'لوحات وتجميعات. أرسل ملفات التصميم والكميات.',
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
      'Skin and bath care. Send your label artwork and describe the sample you have in mind.',
      '护肤与沐浴产品。请发标签设计稿，并说明想要的样品。',
      '護膚與沐浴產品。請傳標籤設計稿，並說明想要的樣品。',
      'عناية بالبشرة والاستحمام. أرسل تصميم الملصق وصف العينة التي تريدها.',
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
      'Printed gift boxes and jars. Send the artwork and the quantity.',
      '印花礼盒与罐子。请发设计稿和数量。',
      '印花禮盒與罐子。請傳設計稿和數量。',
      'علب هدايا ومرطبانات مطبوعة. أرسل التصميم والكمية.',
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

/**
 * The library's words a demo says in its own way: what stands on the page, by language, and what stands there instead. The
 * opening's two go to the section with the page's headline only: in Chinese its button and a form's title start out alike.
 */
function replacements(trade: Trade, demo: BuiltinDemo, locale: DemoLocale) {
  const [line, button] = OPENINGS[demo.id] as readonly [Words, Words]
  // a page in Arabic starts from the English samples
  const said = (en: string, zh: string) => (locale === 'zh-CN' ? zh : locale === 'zh-TW' ? (TRADITIONAL[zh] ?? zh) : en)
  const headline = DEMO_HEADLINES[demo.id] as Words
  const opening: [string, Words][] = [
    [said('Browse our products, or send us your drawing, quantity and questions.', '浏览我们的产品，或把图纸、数量和问题发给我们。'), line],
    [said('Send an inquiry', '发送询盘'), button],
  ]
  const pairs: [string, Words][] = [
    [said('Our products', '我们的产品'), trade.products],
    [said('Product categories', '产品分类'), trade.categoriesTitle],
    [said('All products', '全部产品'), trade.catalog],
    [said('How to start a custom order', '怎样开始定制'), trade.process],
    [said('Have a project in mind?', '有项目计划？'), trade.cta],
    [said('Send us an inquiry', '发送询盘'), trade.form],
    [exampleWord('productText', locale === 'ar' ? 'en' : locale), trade.productText],
    [exampleWord('productText', locale), trade.productText],
  ]
  if (locale === 'ar') opening.push([headline[0], headline])
  const map = (of: [string, Words][]) => new Map(of.map(([from, to]) => [from, to[AT[locale]] as string]))
  return { opening: map(opening), page: map(pairs) }
}

const reworded = (html: string, words: ReadonlyMap<string, string>) =>
  html.replace(/>([^<>]+)</g, (all, text: string) => {
    const instead = words.get(text)
    return instead === undefined ? all : `>${instead}<`
  })

const photo = (n: number) => STARTER_CC0_MEDIA[n - 1] as (typeof STARTER_CC0_MEDIA)[number]
/** Photos that show no one trade's goods: cranes on a waterfront, shelves of boxes */
const NEUTRAL = [3, 6]
const DRAWN = [1, 2, 3, 4, 7, 8, 9].map((n) => exampleDrawing(`00000000-0000-4000-8000-0000000e000${n}`)?.src)
const PRODUCT_DRAWINGS = DRAWN.slice(1, 4)

/** The sections of a page in the order they stand in <main>: the text between them, then each section, in turns */
function sectionsOf(html: string): string[] {
  const from = /<main[^>]*>/.exec(html)
  const to = html.lastIndexOf('</main>')
  if (!from || to < 0) return [html]
  const parts: string[] = []
  let depth = 0
  let done = 0
  const tags = /<(script|style)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w:-]*)\b[^>]*?(\/?)>/g
  tags.lastIndex = from.index + from[0].length
  for (let tag = tags.exec(html); tag && tag.index < to; tag = tags.exec(html)) {
    const [whole, , closing, name, selfClosed] = tag
    if (!name || selfClosed || VOID.has(name.toLowerCase())) continue
    if (!closing) {
      if (depth === 0) {
        parts.push(html.slice(done, tag.index))
        done = tag.index
      }
      depth += 1
    } else if (--depth === 0) {
      parts.push(html.slice(done, tag.index + whole.length))
      done = tag.index + whole.length
    }
  }
  parts.push(html.slice(done))
  return parts
}
const VOID = new Set(['area', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])

const srcOf = (image: string) => / src="([^"]*)"/.exec(image)?.[1]
/** The numbers of the starter photos a piece of a page shows */
const photosIn = (html: string): number[] => STARTER_CC0_MEDIA.flatMap((item, n) => (html.includes(item.publicPath) ? [n + 1] : []))
const pictured = (image: string, n: number, locale: DemoLocale) => {
  const item = photo(n)
  return image
    .replace(/ src="[^"]*"/, ` src="${item.publicPath}"`)
    .replace(/ alt="[^"]*"/, ` alt="${starterCc0Label(item, locale === 'ar' ? 'en' : locale)}"`)
    .replace(/ width="[^"]*"/, ` width="${item.width}"`)
    .replace(/ height="[^"]*"/, ` height="${item.height}"`)
}

/**
 * Puts the trade's words and photos where a compiled page of a demo holds a stand-in. No photo stands in two sections one
 * below the other: where none is left, the card, the picture or the whole row of them goes. Drawings of people and logos stay,
 * because no starter photo shows either.
 */
export function dressDemoPage(html: string, demo: BuiltinDemo, locale: DemoLocale): string {
  const trade = TRADES[demo.industry] as Trade
  const at = AT[locale]
  const exampleName = [exampleWord('product', 'en'), exampleWord('product', locale)]
  const categoryName = locale === 'zh-CN' ? '分类名称' : locale === 'zh-TW' ? (TRADITIONAL.分类名称 ?? '分类名称') : 'Category name'
  // a page written from right to left wraps each word of the shop's in <bdi>
  const name = `(?<=>|: )(?:${exampleName.join('|')})(?=<|")`
  const headed = new RegExp(`<h3>(?:<bdi>)?(?:${exampleName.join('|')})(?:</bdi>)?</h3>`)

  const own = STARTER_CC0_MEDIA.flatMap((item, n) => (item.industry === demo.industry ? [n + 1] : [])).filter((n) => !STARTER_NOT_GOODS.includes(photo(n).slug))
  // the goods carry the names that fit them; a story or the works may also show what belongs to no one trade
  const cards = starterGoodsPhotos(demo.industry).map((item, i) => [STARTER_CC0_MEDIA.indexOf(item) + 1, trade.names[i] as Words] as const)
  const goods = cards.map(([n]) => n)
  const stories = [...own, ...NEUTRAL.filter((n) => !own.includes(n))]
  if (Number(demo.id.slice(4)) > 10) {
    goods.reverse()
    own.reverse()
    stories.reverse()
  }
  const nameOf = (n: number | undefined) => (cards.find(([photo]) => photo === n) ?? cards[0])?.[1][at] as string

  const parts = sectionsOf(html)
  const shown = parts.map(photosIn)
  // where products are shown with their pictures, the categories beside them are words
  const sells = parts.some((part) => (part.match(/<article class="card[\s\S]*?<\/article>/g) ?? []).some((card) => headed.test(card)))
  let category = 0

  const dressed = parts.map((part, i) => {
    // parts are text between sections and sections in turns: the neighbours of a section are two parts away
    const taken = new Set([...(shown[i - 2] ?? []), ...(shown[i] ?? []), ...(shown[i + 2] ?? [])])
    const used: number[] = []
    /** of those still free here, the one seen longest ago on either side */
    const pick = (among: readonly number[]): number | undefined => {
      const distance = (n: number) => Math.min(99, ...shown.map((other, j) => (other.includes(n) ? Math.abs(j - i) : 99)))
      const free = among.filter((n) => !taken.has(n))
      const n = free.sort((a, b) => distance(b) - distance(a))[0]
      if (n !== undefined) {
        taken.add(n)
        used.push(n)
        ;(shown[i] as number[]).push(n)
      }
      return n
    }
    const kind = /class="block-([a-z-]+)/.exec(part)?.[1] ?? ''
    const among = /^(article|social-feed|case-)/.test(kind) || (kind === 'gallery' && part.includes('<figcaption')) ? stories : own

    // cards of things on sale: the photo and its name go together, and a card without a free photo is left out. A row for
    // which none at all is free (the same goods stand right above it) is shown in words.
    const inWords = goods.every((n) => taken.has(n))
    let worded = 0
    let out = part.replace(/<article class="card[^"]*"[^>]*>[\s\S]*?<\/article>/g, (card) => {
      const image = /<img [^>]*>/.exec(card)?.[0]
      if (!image || !headed.test(card) || !PRODUCT_DRAWINGS.includes(srcOf(image))) return card
      // in words, each thing is named once
      const n = inWords ? goods[worded++] : pick(goods)
      if (n === undefined) return ''
      return card.replace(image, inWords ? '' : pictured(image, n, locale)).replace(new RegExp(name, 'g'), nameOf(n))
    })

    // a row of categories is shown with pictures only when each of them has one
    const categories = sells || goods.some((n) => taken.has(n)) ? [] : goods
    let drawnLeft = 0
    // the photo of each category in this row, in the order the names stand
    const pictures: (number | undefined)[] = []
    out = out.replace(
      /(<figure[^>]*>)?(<img [^>]*>)(<figcaption>[\s\S]*?<\/figcaption>)?(<\/figure>)?/g,
      (all, open = '', image: string, caption = '', close = '', offset = 0) => {
        if (!DRAWN.includes(srcOf(image))) return all
        const rest = out.slice(offset + all.length).split('<img ')[0] as string
        let n: number | undefined
        if (rest.includes(`>${categoryName}<`)) {
          const next = categories[category++ % cards.length]
          n = next === undefined ? undefined : pick([next])
          pictures.push(n)
        } else n = pick(among)
        // without a photo a figure goes with its caption: a caption under nothing says nothing
        if (n === undefined) return open && close ? '' : `${open}${caption}${close}`
        drawnLeft += 1
        return `${open}${pictured(image, n, locale)}${caption}${close}`
      },
    )
    // a heading over an empty gallery reads as a promise
    if (kind === 'gallery' && drawnLeft === 0 && !/<img /.test(out)) return ''

    // a category is called what its photo shows, in whatever order this demo shows the photos
    let seen = 0
    out = out.replace(new RegExp(`(?<=>)${categoryName}(?=<)`, 'g'), (unnamed) => {
      const shows = cards.findIndex(([n]) => n === pictures[seen])
      seen += 1
      return trade.categories[shows]?.[at] ?? unnamed
    })

    let sold = 0
    return out.replace(new RegExp(name, 'g'), () => nameOf(used[sold++ % (used.length || 1)]))
  })

  const words = replacements(trade, demo, locale)
  let page = dressed.map((part) => (part.includes('<h1') ? reworded(part, words.opening) : part)).join('')
  let listed = 0
  page = page.replace(new RegExp(`(?<=>)${categoryName}(?=<)`, 'g'), () => trade.categories[listed++ % trade.categories.length]?.[at] as string)
  return reworded(page, words.page)
}
