import type { DbClient } from './types.js';

export interface CuratedPrepLink {
  title: string;
  category: 'aptitude' | 'technical' | 'interview';
  url: string;
  isAllCourses: boolean;
  departmentCodes: ReadonlyArray<string>;
}

const COMPUTING_COURSES = [
  'A-CS',
  'U-CS',
  'U-BCA',
  'U-CT',
  'U-IT',
  'U-CSDA',
  'U-AIML',
] as const;

const DATA_AI_COURSES = ['U-CSDA', 'U-AIML'] as const;

const COMMERCE_COURSES = [
  'U-COM',
  'U-COMCA',
  'U-COMPA',
  'U-COMBA',
  'U-COMBI',
  'U-COMAF',
  'U-COMIT',
  'U-BBACA',
] as const;

const EXCEL_COURSES = [...DATA_AI_COURSES, ...COMMERCE_COURSES] as const;

const LIFE_SCIENCES_COURSES = ['A-CHEM', 'A-BIOC', 'U-BIOT', 'A-BOT', 'A-ZOO'] as const;
const CHEM_BIOC_COURSES = ['A-CHEM', 'A-BIOC'] as const;
const MATH_PHYS_COURSES = ['A-MATH', 'A-PHYS'] as const;

export const CURATED_PREP_LINKS: ReadonlyArray<CuratedPrepLink> = [
  // 1. All courses (Aptitude & Interview)
  {
    title: 'Quantitative Aptitude Practice (IndiaBIX)',
    category: 'aptitude',
    url: 'https://www.indiabix.com/aptitude/questions-and-answers/',
    isAllCourses: true,
    departmentCodes: [],
  },
  {
    title: 'Logical Reasoning Practice (IndiaBIX)',
    category: 'aptitude',
    url: 'https://www.indiabix.com/logical-reasoning/questions-and-answers/',
    isAllCourses: true,
    departmentCodes: [],
  },
  {
    title: 'Verbal Ability Practice (IndiaBIX)',
    category: 'aptitude',
    url: 'https://www.indiabix.com/verbal-ability/questions-and-answers/',
    isAllCourses: true,
    departmentCodes: [],
  },
  {
    title: 'Verbal Reasoning Practice (IndiaBIX)',
    category: 'aptitude',
    url: 'https://www.indiabix.com/verbal-reasoning/questions-and-answers/',
    isAllCourses: true,
    departmentCodes: [],
  },
  {
    title: 'HR Interview Questions and Answers (IndiaBIX)',
    category: 'interview',
    url: 'https://www.indiabix.com/hr-interview/questions-and-answers/',
    isAllCourses: true,
    departmentCodes: [],
  },
  {
    title: 'How to Answer "Tell Me About Yourself" (GeeksforGeeks)',
    category: 'interview',
    url: 'https://www.geeksforgeeks.org/blogs/tell-me-about-yourself-interview-sample/',
    isAllCourses: true,
    departmentCodes: [],
  },
  {
    title: 'Resumes Guide (MIT CAPD)',
    category: 'interview',
    url: 'https://capd.mit.edu/resources/resumes/',
    isAllCourses: true,
    departmentCodes: [],
  },
  {
    title: 'Resumes Resource Hub (Yale OCS)',
    category: 'interview',
    url: 'https://ocs.yale.edu/channels/resumes/',
    isAllCourses: true,
    departmentCodes: [],
  },

  // 2. Computing, Data Analytics, and AI & ML
  {
    title: 'Harvard CS50x — Intro to Computer Science (Full course)',
    category: 'technical',
    url: 'https://cs50.harvard.edu/x/',
    isAllCourses: false,
    departmentCodes: COMPUTING_COURSES,
  },
  {
    title: 'C Programming Tutorial (GeeksforGeeks)',
    category: 'technical',
    url: 'https://www.geeksforgeeks.org/c/c-programming-language/',
    isAllCourses: false,
    departmentCodes: COMPUTING_COURSES,
  },
  {
    title: 'OOP Concepts in Java (GeeksforGeeks)',
    category: 'technical',
    url: 'https://www.geeksforgeeks.org/java/object-oriented-programming-oops-concept-in-java/',
    isAllCourses: false,
    departmentCodes: COMPUTING_COURSES,
  },
  {
    title: 'SQL Tutorial (GeeksforGeeks)',
    category: 'technical',
    url: 'https://www.geeksforgeeks.org/sql/sql-tutorial/',
    isAllCourses: false,
    departmentCodes: COMPUTING_COURSES,
  },
  {
    title: 'PostgreSQL Official SQL Tutorial',
    category: 'technical',
    url: 'https://www.postgresql.org/docs/current/tutorial.html',
    isAllCourses: false,
    departmentCodes: COMPUTING_COURSES,
  },
  {
    title: 'Dev.java Official Java Tutorials',
    category: 'technical',
    url: 'https://dev.java/learn/',
    isAllCourses: false,
    departmentCodes: COMPUTING_COURSES,
  },
  {
    title: 'Java Tutorial (GeeksforGeeks)',
    category: 'technical',
    url: 'https://www.geeksforgeeks.org/java/java/',
    isAllCourses: false,
    departmentCodes: COMPUTING_COURSES,
  },
  {
    title: 'Official Python 3 Tutorial',
    category: 'technical',
    url: 'https://docs.python.org/3/tutorial/index.html',
    isAllCourses: false,
    departmentCodes: COMPUTING_COURSES,
  },
  {
    title: 'Python Tutorial (GeeksforGeeks)',
    category: 'technical',
    url: 'https://www.geeksforgeeks.org/python/python-programming-language-tutorial/',
    isAllCourses: false,
    departmentCodes: COMPUTING_COURSES,
  },
  {
    title: 'MDN — Structuring Content with HTML',
    category: 'technical',
    url: 'https://developer.mozilla.org/en-US/docs/Learn_web_development/Core/Structuring_content',
    isAllCourses: false,
    departmentCodes: COMPUTING_COURSES,
  },
  {
    title: 'MDN — CSS Styling Basics',
    category: 'technical',
    url: 'https://developer.mozilla.org/en-US/docs/Learn_web_development/Core/Styling_basics',
    isAllCourses: false,
    departmentCodes: COMPUTING_COURSES,
  },
  {
    title: 'MDN — Dynamic Scripting with JavaScript',
    category: 'technical',
    url: 'https://developer.mozilla.org/en-US/docs/Learn_web_development/Core/Scripting',
    isAllCourses: false,
    departmentCodes: COMPUTING_COURSES,
  },

  // Shared Excel (Data Analytics, AI & ML, 7 B.Com courses, and BBA CA)
  {
    title: 'Microsoft Excel Help & Guides (Microsoft Support)',
    category: 'technical',
    url: 'https://support.microsoft.com/en-us/excel/',
    isAllCourses: false,
    departmentCodes: EXCEL_COURSES,
  },

  // Data Analytics & AI & ML only
  {
    title: 'Training for Power BI (Microsoft Learn)',
    category: 'technical',
    url: 'https://learn.microsoft.com/en-us/training/powerplatform/power-bi',
    isAllCourses: false,
    departmentCodes: DATA_AI_COURSES,
  },
  {
    title: 'Power BI Documentation (Microsoft Learn)',
    category: 'technical',
    url: 'https://learn.microsoft.com/en-us/power-bi/',
    isAllCourses: false,
    departmentCodes: DATA_AI_COURSES,
  },

  // 3. Commerce & BBA CA
  {
    title: 'Principles of Financial Accounting (OpenStax, Textbook)',
    category: 'technical',
    url: 'https://openstax.org/books/principles-financial-accounting/pages/1-why-it-matters',
    isAllCourses: false,
    departmentCodes: COMMERCE_COURSES,
  },
  {
    title: 'CBIC GST Self-Service Portal (Govt. of India)',
    category: 'technical',
    url: 'https://cbic-gst.gov.in/',
    isAllCourses: false,
    departmentCodes: COMMERCE_COURSES,
  },
  {
    title: 'TRACES — General, Deductor & Taxpayer TDS FAQs',
    category: 'technical',
    url: 'https://traces61contents.tdscpc.gov.in/en/faq-general-tds.html',
    isAllCourses: false,
    departmentCodes: COMMERCE_COURSES,
  },
  {
    title: 'TallyHelp Official Documentation',
    category: 'technical',
    url: 'https://help.tallysolutions.com/',
    isAllCourses: false,
    departmentCodes: COMMERCE_COURSES,
  },
  {
    title: 'RBI — Know Your Customer (KYC) FAQs (PDF)',
    category: 'technical',
    url: 'https://www.rbi.org.in/commonman/Upload/English/FAQs/PDFs/KYC09062025.pdf',
    isAllCourses: false,
    departmentCodes: ['U-COMBI'],
  },
  {
    title: 'RBI Financial Education Portal',
    category: 'technical',
    url: 'https://www.rbi.org.in/financialeducation/Home.aspx',
    isAllCourses: false,
    departmentCodes: ['U-COMBI'],
  },

  // 4. Life Sciences & Chemistry
  {
    title: 'Understanding Medical Words Tutorial (MedlinePlus)',
    category: 'technical',
    url: 'https://medlineplus.gov/medwords/',
    isAllCourses: false,
    departmentCodes: LIFE_SCIENCES_COURSES,
  },
  {
    title: 'Medical Word Parts Reference (MedlinePlus)',
    category: 'technical',
    url: 'https://medlineplus.gov/appendixa.html',
    isAllCourses: false,
    departmentCodes: LIFE_SCIENCES_COURSES,
  },
  {
    title: 'Anatomy and Physiology 2e (OpenStax, Textbook)',
    category: 'technical',
    url: 'https://openstax.org/books/anatomy-and-physiology-2e/pages/1-introduction',
    isAllCourses: false,
    departmentCodes: LIFE_SCIENCES_COURSES,
  },
  {
    title: 'ICD-10-CM Classification Guide (CDC)',
    category: 'technical',
    url: 'https://www.cdc.gov/nchs/icd/icd-10-cm/index.html',
    isAllCourses: false,
    departmentCodes: LIFE_SCIENCES_COURSES,
  },
  {
    title: 'Clinical Trials Overview (WHO)',
    category: 'technical',
    url: 'https://www.who.int/health-topics/clinical-trials',
    isAllCourses: false,
    departmentCodes: LIFE_SCIENCES_COURSES,
  },
  {
    title: 'Good Clinical Practice Training (NIDA, Full course)',
    category: 'technical',
    url: 'https://gcp.nidatraining.org/',
    isAllCourses: false,
    departmentCodes: LIFE_SCIENCES_COURSES,
  },
  {
    title: 'Quality Control & Good Lab Practices (Chemistry LibreTexts, Textbook)',
    category: 'technical',
    url: 'https://chem.libretexts.org/Courses/Northeastern_University/CHEM_1000%3A_General_Chemistry/15%3A_Quality_Assurance/15.2%3A_Quality_Control',
    isAllCourses: false,
    departmentCodes: CHEM_BIOC_COURSES,
  },
  {
    title: 'Laboratory Quality Management System Handbook (WHO, Handbook)',
    category: 'technical',
    url: 'https://www.who.int/publications/i/item/9789241548274',
    isAllCourses: false,
    departmentCodes: CHEM_BIOC_COURSES,
  },

  // 5. Mathematics & Physics
  {
    title: 'Data Interpretation Practice (IndiaBIX)',
    category: 'aptitude',
    url: 'https://www.indiabix.com/data-interpretation/questions-and-answers/',
    isAllCourses: false,
    departmentCodes: MATH_PHYS_COURSES,
  },
  {
    title: 'Introductory Programming Collection (MIT OCW, Full courses)',
    category: 'technical',
    url: 'https://ocw.mit.edu/collections/introductory-programming/',
    isAllCourses: false,
    departmentCodes: MATH_PHYS_COURSES,
  },

  // 6. BA English Literature, B.Sc. Psychology, B.Sc. Costume Design & Fashion
  {
    title: 'Plain Language Guide Series (Digital.gov)',
    category: 'technical',
    url: 'https://digital.gov/guides/plain-language',
    isAllCourses: false,
    departmentCodes: ['A-ENG'],
  },
  {
    title: 'Content Writing 101 (GeeksforGeeks)',
    category: 'technical',
    url: 'https://www.geeksforgeeks.org/techtips/content-writing-guide/',
    isAllCourses: false,
    departmentCodes: ['A-ENG'],
  },
  {
    title: 'Industrial & Organizational Psychology (OpenStax, Textbook)',
    category: 'technical',
    url: 'https://openstax.org/books/psychology-2e/pages/13-1-what-is-industrial-and-organizational-psychology',
    isAllCourses: false,
    departmentCodes: ['U-PSY'],
  },
  {
    title: 'Selecting & Evaluating Employees (OpenStax, Textbook)',
    category: 'technical',
    url: 'https://openstax.org/books/psychology-2e/pages/13-2-industrial-psychology-selecting-and-evaluating-employees',
    isAllCourses: false,
    departmentCodes: ['U-PSY'],
  },
  {
    title: 'Therapy & Treatment Introduction (OpenStax, Textbook)',
    category: 'technical',
    url: 'https://openstax.org/books/psychology-2e/pages/16-introduction',
    isAllCourses: false,
    departmentCodes: ['U-PSY'],
  },
  {
    title: 'Garment Lifecycle and Fashion Shows',
    category: 'technical',
    url: 'https://human.libretexts.org/Bookshelves/Textiles_Apparel_and_Fashion/Enclothe_(Hixson)',
    isAllCourses: false,
    departmentCodes: ['U-CDF'],
  },
  {
    title: 'Textiles, Apparel, and Fashion Bookshelf (Humanities LibreTexts, Textbooks)',
    category: 'technical',
    url: 'https://human.libretexts.org/Bookshelves/Textiles_Apparel_and_Fashion',
    isAllCourses: false,
    departmentCodes: ['U-CDF'],
  },
  {
    title: "Beginner's Guide to Fashion Illustration (Adobe)",
    category: 'technical',
    url: 'https://www.adobe.com/creativecloud/illustration/discover/fashion-illustration.html',
    isAllCourses: false,
    departmentCodes: ['U-CDF'],
  },
  {
    title: 'How to Build a Fashion Portfolio (RMIT University)',
    category: 'technical',
    url: 'https://www.rmit.edu.au/study-with-us/fashion/how-to-build-fashion-portfolio',
    isAllCourses: false,
    departmentCodes: ['U-CDF'],
  },
];

export async function syncCuratedPrepLinks(
  client: DbClient,
  uploadedByUserId: string,
  deptIdsByCode: Map<string, number>,
): Promise<{ hiddenFakeCount: number; insertedCount: number; updatedCount: number }> {
  // Soft-delete old fake placeholder links so history stays intact.
  const hideRes = await client.query<{ id: string }>(
    `UPDATE prep_materials
     SET deleted_at = now()
     WHERE deleted_at IS NULL
       AND (
         content_url ILIKE 'https://prep.example/%'
         OR title ILIKE '%(Fake)%'
       )
     RETURNING id::text AS id`,
  );

  let insertedCount = 0;
  let updatedCount = 0;

  for (const item of CURATED_PREP_LINKS) {
    const resolvedDeptIds: number[] = [];
    if (!item.isAllCourses) {
      for (const code of item.departmentCodes) {
        const deptId = deptIdsByCode.get(code);
        if (deptId === undefined) {
          throw new Error(`Department code not found while loading prep links: ${code}`);
        }
        resolvedDeptIds.push(deptId);
      }
    }

    const existing = await client.query<{ id: string }>(
      `SELECT id::text AS id
       FROM prep_materials
       WHERE deleted_at IS NULL
         AND file_id IS NULL
         AND content_url = $1
       LIMIT 1`,
      [item.url],
    );

    let materialId: string;
    if (existing.rows[0]) {
      materialId = existing.rows[0].id;
      await client.query(
        `UPDATE prep_materials
         SET title = $2, category = $3::prep_category, is_all_courses = $4
         WHERE id = $1`,
        [materialId, item.title, item.category, item.isAllCourses],
      );
      updatedCount += 1;
    } else {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO prep_materials (title, category, content_url, is_all_courses, uploaded_by)
         VALUES ($1, $2::prep_category, $3, $4, $5)
         RETURNING id::text AS id`,
        [item.title, item.category, item.url, item.isAllCourses, uploadedByUserId],
      );
      materialId = inserted.rows[0]!.id;
      insertedCount += 1;
    }

    await client.query('DELETE FROM prep_material_departments WHERE prep_material_id = $1', [
      materialId,
    ]);
    for (const deptId of resolvedDeptIds) {
      await client.query(
        `INSERT INTO prep_material_departments (prep_material_id, department_id)
         VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [materialId, deptId],
      );
    }
  }

  return {
    hiddenFakeCount: hideRes.rows.length,
    insertedCount,
    updatedCount,
  };
}
