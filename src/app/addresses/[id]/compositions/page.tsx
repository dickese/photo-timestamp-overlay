import AddressCompositions from "@/components/AddressCompositions";
import CompositionBrowsePage from "@/components/CompositionBrowsePage";

type Props = { params: Promise<{ id: string }> };

async function Results({ params }: Props) {
  const { id } = await params;
  return <AddressCompositions key={id} addressId={id} />;
}

export default function Page({ params }: Props) {
  return (
    <CompositionBrowsePage title="Compositions theo địa chỉ">
      <Results params={params} />
    </CompositionBrowsePage>
  );
}
