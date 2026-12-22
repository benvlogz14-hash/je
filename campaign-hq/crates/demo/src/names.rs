//! Built-in lists for made-up people. Common first and last names are combined at random, emails use the reserved
//! `example.com` domain and phone numbers the 555-01xx range set aside for fiction, so no sample person is real.

pub const FIRST: &[&str] = &[
    "James", "Mary", "John", "Patricia", "Robert", "Jennifer", "Michael", "Linda", "William", "Elizabeth", "David",
    "Barbara", "Richard", "Susan", "Joseph", "Jessica", "Thomas", "Sarah", "Charles", "Karen", "Daniel", "Nancy",
    "Matthew", "Lisa", "Anthony", "Betty", "Mark", "Margaret", "Donald", "Sandra", "Steven", "Ashley", "Paul",
    "Kimberly", "Andrew", "Emily", "Joshua", "Donna", "Kevin", "Michelle", "Brian", "Carol", "George", "Amanda",
    "Edward", "Melissa", "Ronald", "Deborah", "Timothy", "Stephanie", "Jason", "Rebecca", "Jeffrey", "Laura", "Ryan",
    "Helen", "Jacob", "Sharon", "Gary", "Cynthia", "Nicholas", "Kathleen", "Eric", "Amy", "Stephen", "Shirley",
    "Jonathan", "Angela", "Larry", "Anna", "Justin", "Ruth", "Scott", "Brenda", "Frank", "Pamela", "Brandon", "Nicole",
    "Raymond", "Katherine", "Gregory", "Virginia", "Samuel", "Catherine", "Benjamin", "Christine", "Patrick", "Samantha",
    "Jack", "Debra", "Dennis", "Janet", "Jerry", "Rachel", "Alexander", "Carolyn", "Tyler", "Emma", "Henry", "Maria",
    "Peter", "Diane", "Walter", "Julie", "Ethan", "Joyce", "Noah", "Olivia", "Lucas", "Sophia", "Mason", "Isabella",
    "Logan", "Mia", "Aiden", "Grace", "Elijah", "Chloe", "Owen", "Zoe", "Luis", "Rosa", "Carlos", "Ana", "Miguel",
    "Lucia", "Andre", "Keisha", "Malik", "Imani", "Wei", "Mei", "Raj", "Priya", "Omar", "Leila", "Tomas", "Elena",
];

pub const LAST: &[&str] = &[
    "Smith", "Johnson", "Williams", "Brown", "Jones", "Garcia", "Miller", "Davis", "Rodriguez", "Martinez",
    "Hernandez", "Lopez", "Gonzalez", "Wilson", "Anderson", "Thomas", "Taylor", "Moore", "Jackson", "Martin", "Lee",
    "Perez", "Thompson", "White", "Harris", "Sanchez", "Clark", "Ramirez", "Lewis", "Robinson", "Walker", "Young",
    "Allen", "King", "Wright", "Scott", "Torres", "Nguyen", "Hill", "Flores", "Green", "Adams", "Nelson", "Baker",
    "Hall", "Rivera", "Campbell", "Mitchell", "Carter", "Roberts", "Gomez", "Phillips", "Evans", "Turner", "Diaz",
    "Parker", "Cruz", "Edwards", "Collins", "Reyes", "Stewart", "Morris", "Morales", "Murphy", "Cook", "Rogers",
    "Gutierrez", "Ortiz", "Monroe", "Cooper", "Peterson", "Bailey", "Reed", "Kelly", "Howard", "Ramos", "Kim", "Cox",
    "Ward", "Richardson", "Watson", "Brooks", "Chavez", "Wood", "James", "Bennett", "Gray", "Mendoza", "Ruiz",
    "Hughes", "Price", "Alvarez", "Castillo", "Sanders", "Patel", "Myers", "Long", "Ross", "Foster", "Jimenez",
    "Powell", "Jenkins", "Perry", "Russell", "Sullivan", "Bell", "Coleman", "Butler", "Henderson", "Barnes",
    "Fisher", "Vasquez", "Simmons", "Romero", "Jordan", "Patterson", "Alexander", "Hamilton", "Graham", "Reynolds",
    "Griffin", "Wallace", "Moreno", "West", "Cole", "Hayes", "Bryant", "Herrera", "Gibson", "Ellis", "Tran",
    "Medina", "Aguilar", "Stevens", "Murray", "Ford", "Castro", "Marshall", "Owens", "Harrison", "Fernandez",
    "McDonald", "Woods", "Washington", "Kennedy", "Wells", "Vargas", "Henry", "Chen", "Freeman", "Webb", "Tucker",
    "Guzman", "Burns", "Crawford", "Olson", "Simpson", "Porter", "Hunter", "Gordon", "Mendez", "Silva", "Shaw",
    "Snyder", "Mason", "Dixon", "Munoz", "Hunt", "Hicks", "Holmes", "Palmer", "Wagner", "Black", "Robertson",
    "Boyd", "Rose", "Stone", "Salazar", "Fox", "Warren", "Mills", "Meyer", "Rice", "Schmidt", "Garza", "Daniels",
    "Ferguson", "Nichols", "Stephens", "Soto", "Weaver", "Ryan", "Gardner", "Payne", "Grant", "Dunn", "Kelley",
    "Spencer", "Hawkins", "Arnold", "Pierce", "Vazquez", "Hansen", "Peters", "Santos", "Hart", "Bradley", "Knight",
    "Elliott", "Cunningham", "Duncan", "Armstrong", "Hudson", "Carroll", "Lane", "Riley", "Andrews", "Alvarado",
    "Ray", "Delgado", "Berry", "Perkins", "Hoffman", "Johnston", "Matthews", "Pena", "Richards", "Contreras",
    "Willis", "Carpenter", "Lawrence", "Sandoval",
];

pub const STREETS: &[&str] = &[
    "Maple Street", "Oak Avenue", "Elm Street", "Cedar Lane", "Pine Road", "Main Street", "Church Street",
    "School Street", "Harbor Road", "Shore Drive", "Mill Road", "Spring Street", "Park Avenue", "Hillside Avenue",
    "Meadow Lane", "Orchard Road", "River Road", "Laurel Street", "Chestnut Street", "Walnut Street", "Birch Lane",
    "Highland Avenue", "Water Street", "Center Street", "Green Street", "Summer Street", "Prospect Street",
    "Union Street", "Grove Street", "Willow Way", "Beach Road", "Cottage Street", "Forest Road", "Pleasant Street",
    "Ridge Road", "Sunset Drive", "Valley Road", "Washington Avenue", "Lincoln Street", "Franklin Street",
];

/// Towns in the sample district, with their ZIP codes. Towns are places, not people.
pub const DISTRICT_TOWNS: &[(&str, &str)] = &[
    ("Branford", "06405"),
    ("Guilford", "06437"),
    ("Madison", "06443"),
    ("North Branford", "06471"),
    ("Durham", "06422"),
    ("Killingworth", "06419"),
];

/// Other Connecticut towns.
pub const CT_TOWNS: &[(&str, &str)] = &[
    ("New Haven", "06511"),
    ("Hamden", "06517"),
    ("Hartford", "06103"),
    ("Middletown", "06457"),
    ("East Haven", "06512"),
    ("Clinton", "06413"),
    ("Old Saybrook", "06475"),
    ("Wallingford", "06492"),
    ("West Hartford", "06107"),
    ("Stamford", "06901"),
];

/// Out-of-state donors: (city, state, ZIP).
pub const OTHER_PLACES: &[(&str, &str, &str)] = &[
    ("New York", "NY", "10025"),
    ("Brooklyn", "NY", "11215"),
    ("Boston", "MA", "02116"),
    ("Cambridge", "MA", "02139"),
    ("Providence", "RI", "02906"),
    ("Washington", "DC", "20009"),
    ("Philadelphia", "PA", "19103"),
    ("San Francisco", "CA", "94110"),
    ("Chicago", "IL", "60614"),
    ("Burlington", "VT", "05401"),
    ("Portland", "ME", "04101"),
    ("Montclair", "NJ", "07042"),
];

/// (occupation, employer) pairs. Employers are made up or generic.
pub const JOBS: &[(&str, &str)] = &[
    ("Teacher", "Shoreline Public Schools"),
    ("Retired", "Retired"),
    ("Retired", "Retired"),
    ("Retired", "Retired"),
    ("Nurse", "Harborview Health"),
    ("Attorney", "Bayside Law Group"),
    ("Software engineer", "Northlight Software"),
    ("Small business owner", "Self-employed"),
    ("Physician", "Coastal Family Medicine"),
    ("Professor", "Elm City College"),
    ("Not employed", "Not employed"),
    ("Accountant", "Ledgerline Partners"),
    ("Social worker", "Shoreline Family Services"),
    ("Electrician", "Self-employed"),
    ("Librarian", "Town of Branford"),
    ("Engineer", "Riverbend Engineering"),
    ("Consultant", "Self-employed"),
    ("Real estate agent", "Harbor Homes Realty"),
    ("Pharmacist", "Main Street Pharmacy"),
    ("Student", "Not employed"),
    ("Writer", "Self-employed"),
    ("Contractor", "Shoreline Builders"),
    ("Chef", "The Green Table"),
    ("Firefighter", "Town of Guilford"),
    ("Dentist", "Shoreline Dental"),
    ("Designer", "Self-employed"),
];

pub const EMAIL_DOMAINS: &[&str] = &["example.com", "example.net", "example.org"];

/// `jane.smith3@example.com`
pub fn email(first: &str, last: &str, n: usize, domain: &str) -> String {
    let clean = |s: &str| {
        s.chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect::<String>()
            .to_lowercase()
    };
    format!("{}.{}{}@{}", clean(first), clean(last), n, domain)
}

/// A phone number in the 555-0100 to 555-0199 range, which is reserved for fiction.
pub fn phone(area: &str, n: usize) -> String {
    format!("({area}) 555-01{:02}", n % 100)
}
